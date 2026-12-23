"""Links on a card: ``CardReference`` and its API (#2890).

* ``GET/POST .../cards/{id}/references/`` and ``PATCH/DELETE .../references/{ref_id}/``.
* The URL uses the ``external_ref`` rule; ``title`` is required.
* Annotation roles write; editing or removing someone else's link needs moderator
  rights; anyone with an annotation role may pin; viewers read; non-members 404.
* ``REFERENCE_MAX_PER_CARD`` is counted under the card lock (PostgreSQL race test).
* Every add, edit, pin and remove writes a ``CardActivity`` row and records
  ``card.updated`` with the refetched card.
"""

import threading
from unittest import mock, skipUnless

from django.conf import settings
from django.db import connection, connections
from django.test.utils import CaptureQueriesContext
from django.test import TestCase, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User
from boards import broadcast as _broadcast
from boards.models import Board, BoardMembership, Card, CardActivity, CardReference, Column, Swimlane
from boards.tests.lock_wait import assert_blocked_on_lock
from boards.views.cards import REFERENCE_QUOTA_EXCEEDED, _annotation_denied, _item_patch_refused

HOLD_TIMEOUT = 10.0
SHEET = "https://docs.google.com/spreadsheets/d/abc/edit"


def _fixture(test, prefix):
    test.owner = User.objects.create_user(username=f"{prefix}-owner", password="pass")
    test.collab = User.objects.create_user(username=f"{prefix}-collab", password="pass")
    test.collab2 = User.objects.create_user(username=f"{prefix}-collab2", password="pass")
    test.viewer = User.objects.create_user(username=f"{prefix}-viewer", password="pass")
    test.stranger = User.objects.create_user(username=f"{prefix}-stranger", password="pass")
    test.board = Board.objects.create(name="B", owner=test.owner)
    for user, role in (
        (test.owner, BoardMembership.Role.ADMIN),
        (test.collab, BoardMembership.Role.COLLABORATOR),
        (test.collab2, BoardMembership.Role.COLLABORATOR),
        (test.viewer, BoardMembership.Role.VIEWER),
    ):
        BoardMembership.objects.create(board=test.board, user=user, role=role)
    col = Column.objects.create(board=test.board, name="A", position=0)
    swim = Swimlane.objects.create(board=test.board, name="G", position=0)
    test.card = Card.objects.create(
        board=test.board, column=col, swimlane=swim, title="C", created_by=test.owner, position=0,
    )
    test.url = f"/api/v1/boards/{test.board.pk}/cards/{test.card.pk}/references/"


class _Base(TestCase):
    def setUp(self):
        _fixture(self, "ref2890")
        self.client = APIClient()

    def as_(self, user):
        self.client.force_authenticate(user)
        return self.client

    def add(self, user=None, **body):
        payload = {"url": SHEET, "title": "Affected tenants", **body}
        return self.as_(user or self.collab).post(self.url, payload, format="json")

    def detail(self, ref_id):
        return f"{self.url}{ref_id}/"


class ReferenceCrudTests(_Base):
    def test_create_list_patch_delete(self):
        resp = self.add(description="Why it matters")
        self.assertEqual(resp.status_code, 201, resp.data)
        ref = resp.data
        self.assertEqual(ref["title"], "Affected tenants")
        self.assertEqual(ref["description"], "Why it matters")
        self.assertIsNone(ref["pinned_at"])
        self.assertEqual(ref["created_by"]["id"], self.collab.pk)
        self.assertNotIn("pinned", ref)  # write-only

        listed = self.as_(self.viewer).get(self.url)
        self.assertEqual(listed.status_code, 200)
        self.assertEqual([r["id"] for r in listed.data], [ref["id"]])

        patched = self.as_(self.collab).patch(self.detail(ref["id"]), {"title": "Tenants", "pinned": True}, format="json")
        self.assertEqual(patched.status_code, 200, patched.data)
        self.assertEqual(patched.data["title"], "Tenants")
        self.assertIsNotNone(patched.data["pinned_at"])

        gone = self.as_(self.collab).delete(self.detail(ref["id"]))
        self.assertEqual(gone.status_code, 204)
        self.assertFalse(CardReference.objects.filter(pk=ref["id"]).exists())

    def test_positions_append(self):
        first = self.add().data
        second = self.add().data
        self.assertEqual((first["position"], second["position"]), (0, 1))

    def test_pinned_on_create(self):
        self.assertIsNotNone(self.add(pinned=True).data["pinned_at"])

    def test_title_is_required(self):
        resp = self.as_(self.collab).post(self.url, {"url": SHEET}, format="json")
        self.assertEqual(resp.status_code, 400)
        self.assertIn("title", resp.data)
        self.assertEqual(self.add(title="").status_code, 400)

    def test_unsafe_urls_are_refused(self):
        for bad in (
            "javascript:alert(1)", "data:text/html,x", "https://user:pw@example.com/",
            "http://evil.com\\github.com", "/relative/path", "https://exa mple.com/",
        ):
            with self.subTest(url=bad):
                self.assertEqual(self.add(url=bad).status_code, 400)
        self.assertFalse(CardReference.objects.exists())

    def test_patch_refuses_an_unsafe_url_and_keeps_the_title(self):
        ref = self.add().data
        bad = self.as_(self.collab).patch(self.detail(ref["id"]), {"url": "javascript:x"}, format="json")
        self.assertEqual(bad.status_code, 400)
        ok = self.as_(self.collab).patch(
            self.detail(ref["id"]), {"url": "https://github.com/o/r/pull/4"}, format="json",
        )
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.data["title"], "Affected tenants")

    def test_other_cards_reference_is_404(self):
        other = Card.objects.create(
            board=self.board, column=self.card.column, swimlane=self.card.swimlane, title="D",
            created_by=self.owner, position=1,
        )
        ref = CardReference.objects.create(card=other, url=SHEET, title="x", created_by=self.collab)
        self.assertEqual(self.as_(self.collab).delete(self.detail(ref.pk)).status_code, 404)
        self.assertTrue(CardReference.objects.filter(pk=ref.pk).exists())

    def test_reference_count_on_the_card(self):
        self.add()
        self.add()
        card = self.as_(self.viewer).get(f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/")
        self.assertEqual(card.data["reference_count"], 2)
        self.assertEqual(card.data["attachment_count"], 0)


class ReferencePermissionTests(_Base):
    def test_viewer_reads_but_cannot_write(self):
        ref = self.add().data
        self.assertEqual(self.as_(self.viewer).get(self.url).status_code, 200)
        self.assertEqual(self.add(user=self.viewer).status_code, 403)
        self.assertEqual(self.as_(self.viewer).patch(self.detail(ref["id"]), {"pinned": True}, format="json").status_code, 403)
        self.assertEqual(self.as_(self.viewer).delete(self.detail(ref["id"])).status_code, 403)

    def test_non_member_gets_404_everywhere(self):
        ref = self.add().data
        stranger = self.as_(self.stranger)
        self.assertEqual(stranger.get(self.url).status_code, 404)
        self.assertEqual(stranger.post(self.url, {"url": SHEET, "title": "t"}, format="json").status_code, 404)
        self.assertEqual(stranger.patch(self.detail(ref["id"]), {"title": "t"}, format="json").status_code, 404)
        self.assertEqual(stranger.delete(self.detail(ref["id"])).status_code, 404)

    def test_editing_or_removing_someone_elses_link_needs_moderator_rights(self):
        ref = self.add().data
        other = self.as_(self.collab2)
        self.assertEqual(other.patch(self.detail(ref["id"]), {"title": "Mine now"}, format="json").status_code, 403)
        self.assertEqual(other.delete(self.detail(ref["id"])).status_code, 403)
        self.assertEqual(CardReference.objects.get(pk=ref["id"]).title, "Affected tenants")
        # A board admin may.
        self.assertEqual(self.as_(self.owner).patch(self.detail(ref["id"]), {"title": "Admin"}, format="json").status_code, 200)
        self.assertEqual(self.as_(self.owner).delete(self.detail(ref["id"])).status_code, 204)

    def test_any_annotation_role_may_pin_someone_elses_link(self):
        ref = self.add().data
        resp = self.as_(self.collab2).patch(self.detail(ref["id"]), {"pinned": True}, format="json")
        self.assertEqual(resp.status_code, 200)
        self.assertIsNotNone(resp.data["pinned_at"])

    def test_link_whose_creator_is_gone_counts_as_someone_elses(self):
        ref = CardReference.objects.create(card=self.card, url=SHEET, title="Orphan", created_by=None)
        self.assertEqual(self.as_(self.collab).patch(self.detail(ref.pk), {"title": "x"}, format="json").status_code, 403)
        self.assertEqual(self.as_(self.collab).delete(self.detail(ref.pk)).status_code, 403)


    def test_a_blank_link_title_is_refused(self):
        ref = self.add().data
        for blank in ("", "   "):
            resp = self.as_(self.collab).patch(self.detail(ref["id"]), {"title": blank}, format="json")
            self.assertEqual(resp.status_code, 400, resp.data)
            self.assertIn("title", resp.data)
        self.assertEqual(CardReference.objects.get(pk=ref["id"]).title, "Affected tenants")

    def test_a_plain_member_needs_the_moderator_flag_for_someone_elses_link(self):
        ref = self.add().data
        member = User.objects.create_user(username="ref2890-member", password="pass")
        membership = BoardMembership.objects.create(board=self.board, user=member, role=BoardMembership.Role.MEMBER)
        self.assertEqual(self.as_(member).patch(self.detail(ref["id"]), {"title": "x"}, format="json").status_code, 403)
        self.assertEqual(self.as_(member).delete(self.detail(ref["id"])).status_code, 403)
        membership.is_moderator = True
        membership.save(update_fields=["is_moderator"])
        self.assertEqual(self.as_(member).patch(self.detail(ref["id"]), {"title": "x"}, format="json").status_code, 200)
        self.assertEqual(self.as_(member).delete(self.detail(ref["id"])).status_code, 204)

    def test_list_query_count_is_flat(self):
        """The list reads creators with the links: no query per row."""
        def count():
            client = self.as_(self.viewer)
            with CaptureQueriesContext(connection) as ctx:
                self.assertEqual(client.get(self.url).status_code, 200)
            return len(ctx.captured_queries)

        res = self.add()
        self.assertEqual(res.status_code, 201)
        count()  # warm per-process caches
        one = count()
        for user in (self.owner, self.collab2, self.collab):
            res = self.add(user=user)
            self.assertEqual(res.status_code, 201)
        self.assertEqual(count(), one)


class AbsentInputGuardTests(TestCase):
    """#1075: each guard denies when its input is absent."""

    def test_annotation_denied_refuses_a_missing_role(self):
        self.assertEqual(_annotation_denied(None).status_code, 403)

    def test_patch_guard_treats_a_missing_owner_as_someone_else(self):
        _fixture(self, "absent2890")
        ref = CardReference(card=self.card, url=SHEET, title="t")
        resp = _item_patch_refused(ref, None, {"title": "x"}, self.board, BoardMembership.Role.COLLABORATOR, self.collab)
        self.assertEqual(resp.status_code, 403)

    def test_patch_guard_without_a_role_refuses_an_edit(self):
        _fixture(self, "absent2890b")
        ref = CardReference(card=self.card, url=SHEET, title="t", created_by=self.owner)
        resp = _item_patch_refused(ref, self.owner.pk, {"title": "x"}, self.board, None, self.collab)
        self.assertEqual(resp.status_code, 403)


class ReferenceHistoryAndBroadcastTests(_Base):
    def rows(self, event_type):
        return list(CardActivity.objects.filter(card=self.card, event_type=event_type).order_by("pk"))

    def test_every_write_records_history_and_card_updated(self):
        with mock.patch("boards.views.cards._broadcast.record_board_event") as record:
            ref = self.add().data
            self.as_(self.collab).patch(self.detail(ref["id"]), {"title": "Tenants", "description": "d"}, format="json")
            self.as_(self.collab).patch(self.detail(ref["id"]), {"pinned": True}, format="json")
            self.as_(self.collab).delete(self.detail(ref["id"]))
        events = [c.args[1] for c in record.call_args_list]
        self.assertEqual(events, [_broadcast.EVT_CARD_UPDATED] * 4)
        # The payload is the refetched card, carrying the new count.
        self.assertEqual(record.call_args_list[0].args[2]["reference_count"], 1)
        self.assertEqual(record.call_args_list[-1].args[2]["reference_count"], 0)

        added = self.rows(CardActivity.EventType.REFERENCE_ADDED)
        self.assertEqual(
            [(r.item_text, r.to_value, r.actor_id) for r in added],
            [("Affected tenants", "Affected tenants", self.collab.pk)],
        )
        changed = self.rows(CardActivity.EventType.REFERENCE_CHANGED)
        self.assertEqual(
            [(r.from_value, r.to_value) for r in changed],
            [("title: Affected tenants", "title: Tenants"), ("description: ", "description: d"), ("pinned: no", "pinned: yes")],
        )
        self.assertEqual(changed[0].item_text, "Tenants")
        self.assertEqual(
            [(r.item_text, r.from_value) for r in self.rows(CardActivity.EventType.REFERENCE_REMOVED)],
            [("Tenants", "Tenants")],
        )

    def test_noop_patch_writes_nothing(self):
        ref = self.add().data
        with mock.patch("boards.views.cards._broadcast.record_board_event") as record:
            resp = self.as_(self.collab).patch(self.detail(ref["id"]), {"title": "Affected tenants"}, format="json")
        self.assertEqual(resp.status_code, 200)
        record.assert_not_called()
        self.assertEqual(self.rows(CardActivity.EventType.REFERENCE_CHANGED), [])

    def test_timeline_attachment_group_includes_links(self):
        self.add()
        resp = self.as_(self.viewer).get(
            f"/api/v1/boards/{self.board.pk}/cards/{self.card.pk}/timeline/", {"event_types": "attachment"},
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.data.get("results", resp.data)
        self.assertTrue(any(e.get("event_type") == "reference_added" for e in body), body)
        self.assertIn(CardActivity.EventType.REFERENCE_ADDED, CardActivity.ITEM_TEXT_EVENT_TYPES)


class ReferenceCapTests(_Base):
    def test_default(self):
        self.assertEqual(settings.REFERENCE_MAX_PER_CARD, 100)

    @override_settings(REFERENCE_MAX_PER_CARD=2)
    def test_cap_refuses_the_next_link(self):
        self.assertEqual(self.add().status_code, 201)
        self.assertEqual(self.add().status_code, 201)
        resp = self.add()
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.data["code"], REFERENCE_QUOTA_EXCEEDED)
        self.assertIsInstance(resp.data["code"], str)
        self.assertIn("maximum of 2 links", resp.data["detail"])
        self.assertEqual(CardReference.objects.filter(card=self.card).count(), 2)

    @override_settings(REFERENCE_MAX_PER_CARD=0)
    def test_zero_turns_the_cap_off(self):
        for _ in range(3):
            self.assertEqual(self.add().status_code, 201)


@skipUnless(connection.vendor == "postgresql", "row locks are only observable on PostgreSQL")
class ReferenceCapConcurrencyTests(TransactionTestCase):
    """Two adds racing for the last slot: exactly one wins (#2890, the #2007 shape)."""

    def setUp(self):
        _fixture(self, "race2890")
        patcher = mock.patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)

    @override_settings(REFERENCE_MAX_PER_CARD=1)
    def test_two_concurrent_adds_for_the_last_slot(self):
        from boards.views import cards

        real = cards._per_card_cap_error
        paused, release, results = threading.Event(), threading.Event(), {}

        def holding_check(*args, **kwargs):
            outcome = real(*args, **kwargs)
            if threading.current_thread().name == "first" and not paused.is_set():
                paused.set()
                release.wait(HOLD_TIMEOUT)
            return outcome

        def run(name):
            try:
                client = APIClient()
                client.force_authenticate(self.collab)
                results[name] = client.post(self.url, {"url": SHEET, "title": name}, format="json")
            except Exception as exc:  # surfaced by the assertions below
                results[name] = exc
            finally:
                connections.close_all()

        with mock.patch.object(cards, "_per_card_cap_error", side_effect=holding_check):
            first = threading.Thread(target=run, args=("first",), name="first")
            first.start()
            self.assertTrue(paused.wait(HOLD_TIMEOUT), "first add never reached the cap check")
            second = threading.Thread(target=run, args=("second",), name="second")
            second.start()
            assert_blocked_on_lock(self, second, "second add did not wait for the card lock")
            release.set()
            first.join(HOLD_TIMEOUT)
            second.join(HOLD_TIMEOUT)

        for name in ("first", "second"):
            if isinstance(results.get(name), Exception):
                self.fail(f"{name} raised {type(results[name]).__name__}: {results[name]}")
        self.assertEqual(results["first"].status_code, 201)
        self.assertEqual(results["second"].status_code, 400)
        self.assertEqual(results["second"].data["code"], REFERENCE_QUOTA_EXCEEDED)
        self.assertEqual(CardReference.objects.filter(card=self.card).count(), 1)

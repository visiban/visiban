"""Per-board and instance-wide storage budgets for card files (#2418).

* ``ATTACHMENT_MAX_BYTES_PER_BOARD`` / ``ATTACHMENT_MAX_BYTES_PER_INSTANCE``
  refuse an upload that would take a board's, or the site's, stored file bytes
  over the budget with ``400`` and a stable ``code``; nothing is stored, and
  ``0`` (the default) turns a budget off.
* ``storage_budget_refusal`` is the reusable check: it fails closed on absent
  input (#1075) and outside a transaction.
* The usage is read under an advisory lock, so two uploads to different cards
  of one board (which the card row lock does not serialize) cannot both take
  the last bytes (PostgreSQL tests below).
"""

import ast
import threading
from pathlib import Path
from unittest import mock, skipUnless

from django.conf import settings
from django.core.cache import cache
from django.db import connection, connections, transaction
from django.db.transaction import TransactionManagementError
from django.test import SimpleTestCase, TestCase, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, Card, CardActivity, CardAttachment, Column, Swimlane
from boards.services import storage_budget
from boards.services.storage_budget import (
    BOARD_STORAGE_QUOTA_EXCEEDED,
    INSTANCE_STORAGE_QUOTA_EXCEEDED,
    StorageBudgetRefusal,
    storage_budget_refusal,
)
from boards.tests.lock_wait import assert_blocked_on_lock
from boards.tests.test_attachment_quota_2007 import _MediaRoot, _fixture, _png
from boards.views.cards import ATTACHMENT_QUOTA_EXCEEDED

HOLD_TIMEOUT = 10.0
NO_PER_CARD = {"ATTACHMENT_MAX_PER_CARD": 0, "ATTACHMENT_MAX_BYTES_PER_CARD": 0}


def _second_board(test):
    """A second board owned by the same user, with one card."""
    test.board2 = Board.objects.create(name="B2", owner=test.user)
    BoardMembership.objects.create(board=test.board2, user=test.user, role=BoardMembership.Role.ADMIN)
    col = Column.objects.create(board=test.board2, name="A", position=0)
    swim = Swimlane.objects.create(board=test.board2, name="G", position=0)
    card = Card.objects.create(board=test.board2, column=col, swimlane=swim, title="E", created_by=test.user, position=0)
    test.board2_url = f"/api/v1/boards/{test.board2.pk}/cards/{card.pk}/attachments/"


@override_settings(**NO_PER_CARD)
class StorageBudgetUploadTests(_MediaRoot, TestCase):
    """Each upload is the 100-byte PNG from the #2007 tests."""

    def setUp(self):
        cache.clear()
        self._use_temp_media()
        _fixture(self, "budget2418")
        _second_board(self)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def upload(self, url=None):
        return self.client.post(url or self.url, {"file": _png()}, format="multipart")

    def test_defaults_are_off(self):
        # Backward compatible (#2418): an existing install sees no new limit.
        self.assertEqual(settings.ATTACHMENT_MAX_BYTES_PER_BOARD, 0)
        self.assertEqual(settings.ATTACHMENT_MAX_BYTES_PER_INSTANCE, 0)

    @override_settings(ATTACHMENT_MAX_BYTES_PER_BOARD=150)
    def test_board_budget_spans_cards_and_stores_nothing_on_refusal(self):
        self.assertEqual(self.upload().status_code, 201)
        activities = CardActivity.objects.count()
        files = len(self._stored_files())
        with mock.patch("boards.broadcast.record_board_event") as record:
            res = self.upload(self.other_url)  # a different card on the same board
        self.assertEqual(res.status_code, 400, res.content)
        self.assertEqual(res.data["code"], BOARD_STORAGE_QUOTA_EXCEEDED)
        self.assertIn("150 bytes", res.data["detail"])
        # The limit is named, the usage is not.
        self.assertNotIn("100", res.data["detail"])
        record.assert_not_called()
        self.assertEqual(CardAttachment.objects.filter(card__board=self.board).count(), 1)
        self.assertEqual(len(self._stored_files()), files)
        self.assertEqual(CardActivity.objects.count(), activities)

    @override_settings(ATTACHMENT_MAX_BYTES_PER_BOARD=150)
    def test_board_budget_is_per_board(self):
        self.assertEqual(self.upload().status_code, 201)
        self.assertEqual(self.upload(self.board2_url).status_code, 201)

    @override_settings(ATTACHMENT_MAX_BYTES_PER_BOARD=200)
    def test_an_exact_fit_is_allowed(self):
        self.assertEqual(self.upload().status_code, 201)
        self.assertEqual(self.upload(self.other_url).status_code, 201)
        self.assertEqual(self.upload().status_code, 400)

    @override_settings(ATTACHMENT_MAX_BYTES_PER_INSTANCE=250)
    def test_instance_budget_spans_boards(self):
        self.assertEqual(self.upload().status_code, 201)
        self.assertEqual(self.upload(self.board2_url).status_code, 201)
        res = self.upload(self.other_url)
        self.assertEqual(res.status_code, 400, res.content)
        self.assertEqual(res.data["code"], INSTANCE_STORAGE_QUOTA_EXCEEDED)
        self.assertNotIn("200", res.data["detail"])
        self.assertEqual(CardAttachment.objects.count(), 2)

    @override_settings(ATTACHMENT_MAX_BYTES_PER_BOARD=150, ATTACHMENT_MAX_BYTES_PER_INSTANCE=150)
    def test_board_budget_is_reported_before_the_instance_budget(self):
        self.assertEqual(self.upload().status_code, 201)
        self.assertEqual(self.upload().data["code"], BOARD_STORAGE_QUOTA_EXCEEDED)

    @override_settings(ATTACHMENT_MAX_PER_CARD=1, ATTACHMENT_MAX_BYTES_PER_BOARD=150)
    def test_per_card_quota_is_checked_first(self):
        self.assertEqual(self.upload().status_code, 201)
        self.assertEqual(self.upload().data["code"], ATTACHMENT_QUOTA_EXCEEDED)

    @override_settings(ATTACHMENT_MAX_BYTES_PER_BOARD=0, ATTACHMENT_MAX_BYTES_PER_INSTANCE=0)
    def test_zero_turns_both_budgets_off(self):
        for _ in range(3):
            self.assertEqual(self.upload().status_code, 201)

    def test_files_over_a_lowered_budget_are_kept_and_a_delete_frees_room(self):
        for _ in range(3):
            self.assertEqual(self.upload().status_code, 201)
        with override_settings(ATTACHMENT_MAX_BYTES_PER_BOARD=250):
            self.assertEqual(self.upload().status_code, 400)
            self.assertEqual(CardAttachment.objects.filter(card__board=self.board).count(), 3)
            first = CardAttachment.objects.filter(card=self.card).first()
            self.assertEqual(self.client.delete(f"{self.url}{first.pk}/").status_code, 204)
            self.assertEqual(CardAttachment.objects.filter(card__board=self.board).count(), 2)
            self.assertEqual(self.upload(self.other_url).status_code, 400)  # 200 + 100 > 250
            second = CardAttachment.objects.filter(card=self.card).first()
            self.assertEqual(self.client.delete(f"{self.url}{second.pk}/").status_code, 204)
            self.assertEqual(self.upload(self.other_url).status_code, 201)

    @override_settings(ATTACHMENT_MAX_BYTES_PER_BOARD=150)
    def test_viewer_on_a_full_board_gets_403_not_the_budget_error(self):
        self.assertEqual(self.upload().status_code, 201)
        viewer = User.objects.create_user(username="budget2418_v", password="pass")
        BoardMembership.objects.create(board=self.board, user=viewer, role=BoardMembership.Role.VIEWER)
        client = APIClient()
        client.force_authenticate(viewer)
        self.assertEqual(client.post(self.other_url, {"file": _png()}, format="multipart").status_code, 403)


class StorageBudgetHelperTests(TestCase):
    """The helper itself, as the next writers (#2895-#2897) will call it."""

    def setUp(self):
        _fixture(self, "budgethelper2418")

    @override_settings(ATTACHMENT_MAX_BYTES_PER_BOARD=10)
    def test_refusal_carries_a_code_and_a_rest_body(self):
        with transaction.atomic():
            refusal = storage_budget_refusal(self.board.pk, 11)
        self.assertIsInstance(refusal, StorageBudgetRefusal)
        self.assertEqual(refusal.as_body(), {"code": BOARD_STORAGE_QUOTA_EXCEEDED, "detail": refusal.detail})

    @override_settings(ATTACHMENT_MAX_BYTES_PER_BOARD=10, ATTACHMENT_MAX_BYTES_PER_INSTANCE=10)
    def test_room_left_returns_none(self):
        with transaction.atomic():
            self.assertIsNone(storage_budget_refusal(self.board.pk, 10))
            self.assertIsNone(storage_budget_refusal(self.board.pk, 0))

    def _attach(self, card, size):
        return CardAttachment.objects.create(card=card, file="attachments/x", filename="x", size=size,
                                             uploaded_by=self.user)

    def test_board_is_new_leaves_the_boards_own_rows_out_of_both_sums(self):
        """#3355: the import inserts its rows first, then checks with the same bytes as incoming."""
        _second_board(self)
        self._attach(self.card, 60)  # another board's file: still counted against the site
        self._attach(self.board2.cards.get(), 100)  # the new board's own, already inserted
        with override_settings(ATTACHMENT_MAX_BYTES_PER_BOARD=100, ATTACHMENT_MAX_BYTES_PER_INSTANCE=160):
            with transaction.atomic():
                self.assertIsNone(storage_budget_refusal(self.board2.pk, 100, board_is_new=True))
                # Without the flag the board's own rows are counted twice.
                self.assertEqual(storage_budget_refusal(self.board2.pk, 100).code, BOARD_STORAGE_QUOTA_EXCEEDED)
        with override_settings(ATTACHMENT_MAX_BYTES_PER_INSTANCE=159), transaction.atomic():
            self.assertEqual(
                storage_budget_refusal(self.board2.pk, 100, board_is_new=True).code, INSTANCE_STORAGE_QUOTA_EXCEEDED,
            )
        with override_settings(ATTACHMENT_MAX_BYTES_PER_BOARD=99), transaction.atomic():
            self.assertEqual(
                storage_budget_refusal(self.board2.pk, 100, board_is_new=True).code, BOARD_STORAGE_QUOTA_EXCEEDED,
            )

    def test_board_lock_key_folds_into_int4(self):
        for board_id in (1, 2**31 - 1, 2**31, 2**40, 2**63 - 1):
            ns, objid = storage_budget._board_lock_key(board_id)
            self.assertEqual(ns, storage_budget.BOARD_BUDGET_LOCK_NAMESPACE)
            self.assertTrue(-(2**31) <= objid < 2**31, board_id)


class StorageBudgetAbsentInputTests(SimpleTestCase):
    """Absent input fails closed (#1075), with budgets on or off.

    A ``SimpleTestCase`` runs outside any transaction, which is what the
    atomic-block guard needs; every case raises before touching the database.
    """

    def test_absent_board_raises(self):
        for limits in ({}, {"ATTACHMENT_MAX_BYTES_PER_BOARD": 10}, {"ATTACHMENT_MAX_BYTES_PER_INSTANCE": 10}):
            with self.subTest(limits=limits), override_settings(**limits), self.assertRaises(ValueError):
                storage_budget_refusal(None, 1)

    def test_absent_or_malformed_size_raises(self):
        for size in (None, -1, 1.5, "10", True):
            with self.subTest(size=size), self.assertRaises(ValueError):
                storage_budget_refusal(1, size)

    def test_outside_a_transaction_raises(self):
        for limits in ({}, {"ATTACHMENT_MAX_BYTES_PER_BOARD": 10}):
            with self.subTest(limits=limits), override_settings(**limits), self.assertRaises(
                TransactionManagementError,
            ):
                storage_budget_refusal(1, 1)


@skipUnless(connection.vendor == "postgresql", "advisory locks are only observable on PostgreSQL")
@override_settings(**NO_PER_CARD)
class StorageBudgetConcurrencyTests(_MediaRoot, TransactionTestCase):
    """Two uploads racing for the last bytes: exactly one wins.

    ``first`` passes the budget check and holds its transaction (and the
    budget lock) open; ``second`` uploads to a DIFFERENT card, so no card row
    lock is shared, and must still wait on the budget lock, then read the
    committed usage and be refused.
    """

    def setUp(self):
        cache.clear()
        self._use_temp_media()
        _fixture(self, "race2418")
        _second_board(self)
        patcher = mock.patch("boards.broadcast.broadcast_board_event")
        patcher.start()
        self.addCleanup(patcher.stop)

    def _race(self, second_url, code):
        real = storage_budget.storage_budget_refusal
        paused, release, results = threading.Event(), threading.Event(), {}

        def holding_check(*args, **kwargs):
            outcome = real(*args, **kwargs)
            if threading.current_thread().name == "first" and not paused.is_set():
                paused.set()
                release.wait(HOLD_TIMEOUT)
            return outcome

        def run(name, url):
            try:
                client = APIClient()
                client.force_authenticate(self.user)
                results[name] = client.post(url, {"file": _png()}, format="multipart")
            except Exception as exc:  # surfaced by the assertions below
                results[name] = exc
            finally:
                connections.close_all()

        # Patched once, in the main thread: a mock.patch inside the threads
        # would leak process-wide.
        with mock.patch.object(storage_budget, "storage_budget_refusal", side_effect=holding_check):
            first = threading.Thread(target=run, args=("first", self.url), name="first")
            first.start()
            self.assertTrue(paused.wait(HOLD_TIMEOUT), "first upload never reached the budget check")
            second = threading.Thread(target=run, args=("second", second_url), name="second")
            second.start()
            assert_blocked_on_lock(self, second, "second upload did not wait for the budget lock")
            release.set()
            first.join(HOLD_TIMEOUT)
            second.join(HOLD_TIMEOUT)

        for name in ("first", "second"):
            if isinstance(results.get(name), Exception):
                self.fail(f"{name} raised {type(results[name]).__name__}: {results[name]}")
        self.assertEqual(results["first"].status_code, 201)
        self.assertEqual(results["second"].status_code, 400)
        self.assertEqual(results["second"].data["code"], code)
        self.assertEqual(CardAttachment.objects.count(), 1)

    @override_settings(ATTACHMENT_MAX_BYTES_PER_BOARD=150)
    def test_two_uploads_to_different_cards_for_the_boards_last_bytes(self):
        self._race(self.other_url, BOARD_STORAGE_QUOTA_EXCEEDED)

    @override_settings(ATTACHMENT_MAX_BYTES_PER_INSTANCE=150)
    def test_two_uploads_to_different_boards_for_the_sites_last_bytes(self):
        self._race(self.board2_url, INSTANCE_STORAGE_QUOTA_EXCEEDED)


# -- Rule 21 entry-point scan (docs/development/security-invariants.md). --

_BACKEND_ROOT = Path(__file__).resolve().parents[2]
# Operator-run or fixture writers with no user-supplied bytes (Rule 21 table).
_RULE21_EXEMPT = {
    "boards/management/commands/benchmark.py",
    "boards/management/commands/seed_demo_data.py",
    "schemathesis_hooks.py",
}
_WRITER_METHODS = {"create", "bulk_create", "get_or_create", "update_or_create"}


def _is_attachment_writer(node):
    if not isinstance(node, ast.Call):
        return False
    f = node.func
    if isinstance(f, ast.Name):  # CardAttachment(...) followed by save()
        return f.id == "CardAttachment"
    return (
        isinstance(f, ast.Attribute)
        and f.attr in _WRITER_METHODS
        and isinstance(f.value, ast.Attribute)
        and f.value.attr == "objects"
        and isinstance(f.value.value, ast.Name)
        and f.value.value.id == "CardAttachment"
    )


def card_attachment_writer_violations(source, rel):
    """Functions in ``source`` that write a CardAttachment without the budget check."""
    tree = ast.parse(source)
    out = []
    for fn in ast.walk(tree):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        if not any(_is_attachment_writer(n) for n in ast.walk(fn)):
            continue
        if "storage_budget_refusal" not in ast.unparse(fn):
            out.append(
                f"{rel}:{fn.lineno} {fn.name}() writes a CardAttachment without calling "
                "storage_budget_refusal (Rule 21, docs/development/security-invariants.md)"
            )
    return out


class CardAttachmentWriterEntryPointTests(SimpleTestCase):
    """Rule 21: every CardAttachment writer calls ``storage_budget_refusal``.

    Presence-only, per function: it does not check ordering or that every branch
    is covered. Not scanned: writes through a variable alias of the model.
    """

    def test_every_attachment_writer_calls_the_budget_check(self):
        failures, seen = [], 0
        for path in sorted(_BACKEND_ROOT.rglob("*.py")):
            rel = path.relative_to(_BACKEND_ROOT).as_posix()
            if "/tests/" in f"/{rel}" or "/migrations/" in rel or rel in _RULE21_EXEMPT:
                continue
            if rel.rsplit("/", 1)[-1].startswith("test_") or ".venv" in rel:
                continue
            source = path.read_text()
            if "CardAttachment" not in source:
                continue
            found = card_attachment_writer_violations(source, rel)
            seen += source.count("CardAttachment")
            failures.extend(found)
        self.assertGreater(seen, 0)
        self.assertEqual(failures, [], "\n".join(failures))

    def test_scan_finds_the_known_writer(self):
        src = (_BACKEND_ROOT / "boards/views/cards.py").read_text()
        self.assertIn("storage_budget_refusal", src)
        tree = ast.parse(src)
        self.assertTrue(any(_is_attachment_writer(n) for n in ast.walk(tree)))

    def test_negative_control_flags_unguarded_writers(self):
        bad = "def up(card, f):\n    CardAttachment.objects.create(card=card, file=f)\n"
        bad2 = "def up(card, f):\n    a = CardAttachment(card=card)\n    a.save()\n"
        good = "def up(card, f):\n    storage_budget_refusal(1, 2)\n    CardAttachment.objects.create(card=card)\n"
        self.assertEqual(len(card_attachment_writer_violations(bad, "x.py")), 1)
        self.assertEqual(len(card_attachment_writer_violations(bad2, "x.py")), 1)
        self.assertEqual(card_attachment_writer_violations(good, "x.py"), [])

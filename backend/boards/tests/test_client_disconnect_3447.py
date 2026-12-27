"""What a request does after its client has gone (#3447).

``RequestFinishesOnItsOwnTests`` covers ``visiban.client_disconnect``: once the
server cancels a request whose client has gone, the request still runs to its
normal end. ``AbandonedExportTests`` covers the board export, which reads its
cards in chunks and stops at the next one.

The first class needs no database.
"""

import asyncio
import gc
import threading
import time
import weakref
from unittest import mock

from asgiref.sync import async_to_sync
from django.core.asgi import get_asgi_application
from django.core.signals import request_finished, request_started
from django.db import close_old_connections
from django.http import HttpResponse
from django.test import SimpleTestCase, override_settings
from django.urls import path

from boards.models import BoardExportLog, CardActivity
from boards.tests.test_analytics_disconnect_2846 import _receivers, _Request
from boards.tests.test_export_json_spooled_3357 import _SpoolRecorder
from boards.tests.test_export_relations_history_2413 import _Fixture
from boards.views import group_bundle as gb
from boards.views import import_export as ie
from groups.models import Group, GroupMembership
from visiban import client_disconnect
from visiban.client_disconnect import ClientDisconnectSignal

# Far above how long any of these takes. The view gives up on its own after
# VIEW_SECONDS, so that a failure is a failed assertion.
PROMPT_SECONDS = 20
VIEW_SECONDS = 5

BODY = {"type": "http.request", "body": b"x", "more_body": False}
GONE = {"type": "http.disconnect"}

_started = threading.Event()
_release = threading.Event()
_steps = []


async def _on_the_loop():
    return asyncio.get_running_loop()


def _held_view(request):
    """A sync view that works until released, then uses the server's event loop, as a board event does."""
    _started.set()
    if not _release.wait(VIEW_SECONDS):
        _steps.append("gave up")
        return HttpResponse("gave up")
    _steps.append(async_to_sync(_on_the_loop)())
    return HttpResponse("done")


urlpatterns = [path("held/", _held_view)]


async def _until(condition):
    stop = time.monotonic() + PROMPT_SECONDS
    while not condition():
        if time.monotonic() > stop:
            raise AssertionError("not reached in time")
        await asyncio.sleep(0.01)


@override_settings(ROOT_URLCONF=__name__, MIDDLEWARE=[])
class RequestFinishesOnItsOwnTests(SimpleTestCase):
    def setUp(self):
        _started.clear()
        _release.clear()
        _steps.clear()

    def test_the_view_runs_to_its_end_after_the_server_cancels_the_request(self):
        app = ClientDisconnectSignal(get_asgi_application())
        finished = []

        def on_finished(**kwargs):
            finished.append(list(_steps))

        async def run():
            queue, sent = asyncio.Queue(), []
            queue.put_nowait({"type": "http.request", "body": b"", "more_body": False})

            async def send(message):
                sent.append(message)

            served = asyncio.ensure_future(app(_Request(app, "/held/").scope, queue.get, send))
            await _until(_started.is_set)
            queue.put_nowait({"type": "http.disconnect"})
            for _ in range(20):
                await asyncio.sleep(0.01)
            self.assertFalse(served.done())
            served.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await served
            # Over for the server while the view is still working.
            self.assertEqual((_steps, finished), ([], []))
            self.assertEqual(len(client_disconnect._finishing), 1)
            _release.set()
            await _until(lambda: not client_disconnect._finishing)
            self.assertEqual(sent, [])
            return asyncio.get_running_loop()

        db_receivers = [(request_started, close_old_connections), (request_finished, close_old_connections)]
        with _receivers(off=db_receivers, on=[(request_finished, on_finished)]):
            loop = asyncio.run(run())
        self.assertEqual(_steps, [loop])
        # The receivers ran once, after the view.
        self.assertEqual(finished, [[loop]])

    def _canceled(self, app, *messages, release=None):
        """Cancel a request to ``app`` once it runs, with ``messages`` delivered.

        ``release`` is set after the server has let go of the request.
        """
        async def run():
            queue, entered = asyncio.Queue(), asyncio.Event()
            for message in messages:
                queue.put_nowait(message)

            async def entering(scope, receive, send):
                entered.set()
                await app(scope, receive, send)

            served = asyncio.ensure_future(ClientDisconnectSignal(entering)({"type": "http"}, queue.get, None))
            await entered.wait()
            served.cancel()
            try:
                await served
            except asyncio.CancelledError:
                outcome = "canceled"
            else:
                outcome = "returned"
            waiting = len(client_disconnect._finishing)
            if release is not None:
                release.set()
            await _until(lambda: not client_disconnect._finishing)
            return outcome, waiting

        return asyncio.run(run())

    def test_a_request_whose_client_is_still_there_is_canceled_and_waited_for(self):
        seen = []

        async def app(scope, receive, send):
            try:
                await receive()
            except asyncio.CancelledError:
                seen.append("canceled")
                await asyncio.sleep(0.05)
                seen.append("cleaned up")
                raise

        self.assertEqual(self._canceled(app), ("canceled", 0))
        self.assertEqual(seen, ["canceled", "cleaned up"])

    def test_an_app_that_absorbs_that_cancellation_returns(self):
        async def app(scope, receive, send):
            try:
                await receive()
            except asyncio.CancelledError:
                return

        self.assertEqual(self._canceled(app), ("returned", 0))

    def test_an_error_after_the_server_let_go_is_logged(self):
        let_go = asyncio.Event()

        async def app(scope, receive, send):
            await receive()
            await let_go.wait()
            raise RuntimeError("late")

        with self.assertLogs(client_disconnect.logger, "ERROR") as logs:
            self.assertEqual(self._canceled(app, GONE, release=let_go), ("canceled", 1))
        self.assertEqual(str(logs.records[0].exc_info[1]), "late")

    def test_a_disconnect_the_app_has_not_read_yet_counts(self):
        let_go = asyncio.Event()
        read = []

        async def app(scope, receive, send):
            event = client_disconnect.disconnect_signal()
            await let_go.wait()
            read.append(event.is_set())
            read.extend([await receive(), await receive()])

        self.assertEqual(self._canceled(app, BODY, GONE, release=let_go), ("canceled", 1))
        # The app still gets both messages, in order.
        self.assertEqual(read, [True, BODY, GONE])

    def test_an_unread_body_alone_is_not_a_disconnect(self):
        read = []

        async def app(scope, receive, send):
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                read.append(await receive())
                raise

        self.assertEqual(self._canceled(app, BODY), ("canceled", 0))
        self.assertEqual(read, [BODY])

    def test_a_message_the_app_is_waiting_for_is_left_to_it(self):
        async def run():
            queue = asyncio.Queue()
            messages = client_disconnect._Messages(queue.get)
            waiting = asyncio.ensure_future(messages.receive())
            await asyncio.sleep(0)
            queue.put_nowait(GONE)
            before = messages.client_has_left()
            return before, await asyncio.wait_for(waiting, PROMPT_SECONDS), messages.client_has_left()

        self.assertEqual(asyncio.run(run()), (False, GONE, True))

    def test_an_error_or_a_cancellation_of_the_app_reaches_the_server(self):
        for error in (RuntimeError, asyncio.CancelledError):
            async def app(scope, receive, send):
                raise error

            with self.subTest(error), self.assertRaises(error):
                asyncio.run(ClientDisconnectSignal(app)({"type": "http"}, None, None))
            self.assertEqual(client_disconnect._finishing, set())

    def test_a_cancellation_just_after_the_app_ended_leaves_its_outcome(self):
        for error in (RuntimeError("late"), None):
            async def run():
                asked = []

                async def app(scope, receive, send):
                    # Queued ahead of the task's own callbacks, so it lands
                    # one turn after the app ends.
                    asyncio.get_running_loop().call_soon(lambda: asked.append(served.cancel()))
                    if error:
                        raise error
                    return "result"

                served = asyncio.ensure_future(ClientDisconnectSignal(app)({"type": "http"}, None, None))
                try:
                    return await served
                finally:
                    self.assertEqual(asked, [True])

            with self.subTest(error=error):
                if error:
                    with self.assertRaisesMessage(RuntimeError, "late"):
                        asyncio.run(run())
                else:
                    self.assertEqual(asyncio.run(run()), "result")
                self.assertEqual(client_disconnect._finishing, set())

    def test_an_error_does_not_keep_the_request_alive(self):
        class Held:
            pass

        refs = []

        async def app(scope, receive, send):
            held = Held()
            refs.append(weakref.ref(held))
            raise RuntimeError("x")

        async def run():
            try:
                await ClientDisconnectSignal(app)({"type": "http"}, None, None)
            except RuntimeError:
                pass
            await asyncio.sleep(0)
            return refs[0]() is None

        gc.disable()
        try:
            self.assertTrue(asyncio.run(run()))
        finally:
            gc.enable()


class AbandonedExportTests(_Fixture):
    def setUp(self):
        super().setUp()
        self.build_rich_board()
        self.url = f"/api/v1/boards/{self.board.pk}/export/"

    def _export(self, event, fmt):
        with mock.patch.object(ie, "disconnect_signal", return_value=event), \
                mock.patch.object(ie.BoardExportThrottle, "allow_request", return_value=True), \
                mock.patch.object(ie.BoardExportFilesThrottle, "allow_request", return_value=True):
            response = self.client.get(self.url, {"format": fmt})
            # A streamed body reads the board as it is consumed.
            return response, response.getvalue()

    def test_an_export_whose_client_has_gone_stops_and_is_not_logged(self):
        event = threading.Event()
        event.set()
        recorder = _SpoolRecorder()
        for fmt in ("json", "csv", "zip"):
            with self.subTest(fmt):
                with recorder.patch():
                    self.assertEqual(self._export(event, fmt)[0].status_code, 499)
        # The temporary files of the JSON export and the export with files.
        self.assertEqual([spool.closed for spool in recorder.opened], [True, True])
        # No data left the server.
        self.assertFalse(BoardExportLog.objects.filter(board=self.board).exists())

    def test_an_export_with_no_signal_or_an_unset_one_runs_to_its_end(self):
        # Absent input (#1075): no signal is never read as "gone".
        for event in (None, threading.Event()):
            for fmt in ("json", "csv", "zip"):
                with self.subTest(event=event, fmt=fmt):
                    response, body = self._export(event, fmt)
                    self.assertEqual(response.status_code, 200)
                    self.assertGreater(len(body), 100)
        self.assertEqual(BoardExportLog.objects.filter(board=self.board).count(), 6)

    def test_a_group_export_stops_the_same_way(self):
        group = Group.objects.create(name="Exports", owner=self.owner)
        GroupMembership.objects.create(group=group, user=self.owner, role=GroupMembership.Role.ADMIN)
        self.board.group = group
        self.board.save(update_fields=["group"])
        gone = threading.Event()
        gone.set()
        for event, expected, logged in ((gone, 499, 0), (None, 200, 1)):
            with self.subTest(expected), mock.patch.object(ie, "disconnect_signal", return_value=event):
                self.assertEqual(self.client.get(f"/api/v1/groups/{group.pk}/export/").status_code, expected)
                self.assertEqual(BoardExportLog.objects.filter(board=self.board).count(), logged)

    def test_the_reader_stops_at_the_next_chunk(self):
        event = threading.Event()
        cards = self.board.cards.all()
        total = cards.count()
        self.assertGreater(total, 2)
        with mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", 1), \
                mock.patch.object(ie, "disconnect_signal", return_value=event):
            rows = ie._iter_export_cards(cards)
            next(rows)
            next(rows)
            event.set()
            with self.assertNumQueries(0), self.assertRaises(ie._ExportAbandoned):
                next(rows)

    def _three_deleted_cards(self):
        """Two more beside the fixture's one; returns the rows each card has."""
        for i in range(2):
            self._deleted_card(f"Gone {i}", minutes=200 + 30 * i)
        # Enough of one type that a chunk of two cards' rows is still a full page.
        history = CardActivity.objects.filter(board=self.board, card__isnull=True)
        for row in {a.card_uid: a for a in history}.values():
            CardActivity.objects.bulk_create(
                CardActivity(
                    board=self.board, card_uid=row.card_uid, card_title=row.card_title,
                    actor=row.actor, event_type=row.event_type,
                )
                for _ in range(5)
            )
        counts = [rows.count() for rows, _ in ie._deleted_history_reads(self.board)]
        per_card = sum(counts) // 3
        self.assertEqual(sum(counts), 3 * per_card, counts)
        self.assertGreaterEqual(max(counts), 2 * per_card, counts)
        return per_card

    def test_the_deleted_card_history_stops_at_the_next_group(self):
        per_card = self._three_deleted_cards()
        # A group of one card, and a group of two with one card left over.
        for size, sent in ((1, 1), (2 * per_card, 2)):
            event = threading.Event()
            with self.subTest(size=size), mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", size), \
                    mock.patch.object(ie, "disconnect_signal", return_value=event):
                entries = ie._deleted_card_history_export(self.board)
                next(entries)
                event.set()
                for _ in range(sent - 1):
                    next(entries)
                with self.assertNumQueries(0), self.assertRaises(ie._ExportAbandoned):
                    next(entries)

    def test_the_deleted_card_history_is_not_read_for_a_client_that_has_gone(self):
        event = threading.Event()
        event.set()
        with mock.patch.object(ie, "disconnect_signal", return_value=event), \
                self.assertNumQueries(0), self.assertRaises(ie._ExportAbandoned):
            next(ie._deleted_card_history_export(self.board))

    def test_the_deleted_card_history_with_no_signal_runs_to_its_end(self):
        per_card = self._three_deleted_cards()
        for event in (None, threading.Event()):
            for size in (1, 2 * per_card, 500):
                with self.subTest(event=event, size=size), mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", size), \
                        mock.patch.object(ie, "disconnect_signal", return_value=event):
                    self.assertEqual(len(list(ie._deleted_card_history_export(self.board))), 3)

    def test_the_group_export_links_stop_at_the_next_batch(self):
        index = {pk: i for i, pk in enumerate(self.board.cards.values_list("pk", flat=True))}
        self.assertGreater(len(index), 2)
        for gone, calls in ((True, 1), (False, len(index))):
            event = threading.Event()

            def read(*args, **kwargs):
                if gone:
                    event.set()
                return {}

            with self.subTest(gone=gone), mock.patch.object(gb, "_LINK_READ_CHUNK", 1), \
                    mock.patch.object(ie, "disconnect_signal", return_value=event), \
                    mock.patch.object(gb.card_links, "parents_for_viewer", side_effect=read) as parents:
                if gone:
                    with self.assertRaises(ie._ExportAbandoned):
                        gb._links_export([self.board], [index], self.owner)
                else:
                    self.assertEqual(gb._links_export([self.board], [index], self.owner), [])
                self.assertEqual(parents.call_count, calls)

    def test_a_stream_whose_client_left_ends_without_an_error_log(self):
        def abandoned():
            yield "ok"
            raise ie._ExportAbandoned()

        async def run():
            seen = []
            with self.assertRaises(asyncio.CancelledError):
                async for piece in ie._stream_under_asgi(abandoned(), 7):
                    seen.append(piece)
            return seen

        with self.assertNoLogs(ie.logger, "ERROR"):
            self.assertEqual(async_to_sync(run)(), [b"ok"])

"""The JSON board export is written to a spooled file a card at a time (#3357).

The export used to hold every card, the retained history of deleted cards, the
JSON text and the response bytes at once. Now each entry is built, written and
dropped, and the finished file is sent: whole when it is small, a piece at a
time when it is not.

Old and new files were byte-identical, plain and with files, for an admin and a
viewer, on every gallery sample and on a board with every history type.
"""
import asyncio
import collections
import gc
import io
import json
import tempfile
import tracemalloc
import weakref
import zipfile
from unittest import mock

from asgiref.sync import async_to_sync
from django.conf import settings
from django.core.cache import cache
from django.core.files.base import ContentFile
from django.core.handlers.asgi import ASGIHandler
from django.db import connection, connections
from django.test import AsyncClient, SimpleTestCase
from django.test.utils import CaptureQueriesContext

from accounts.models import User
from boards.models import (
    Board, BoardExportLog, BoardMembership, Card, CardActivity, CardAttachment, CardBlock, CardComment, CardExternalRef,
    CardMovement, Swimlane,
    SwimlaneCustomFieldDefinition, SwimlaneCustomFieldValue,
)
from boards.tests.test_export_relations_history_2413 import _at, _Fixture
from boards.views import import_export as ie
from visiban.client_disconnect import ClientDisconnectSignal

CONTACT = "lane-contact-3357@example.com"


class _SpoolRecorder:
    """Stands in for ``tempfile`` in the export module, so a test sees every file an export opened."""

    def __init__(self):
        self.opened = []

    def SpooledTemporaryFile(self, *args, **kwargs):  # noqa: N802 -- the name it stands in for
        spool = tempfile.SpooledTemporaryFile(*args, **kwargs)
        self.opened.append(spool)
        return spool

    def patch(self):
        return mock.patch.object(ie, "tempfile", self)


def _streamed():
    """Send every JSON export from the file, as a large board's is."""
    return mock.patch.object(ie, "_EXPORT_SPOOL_MEMORY_BYTES", 16)


class _ResponseFixture(_Fixture):
    """Tests that close a response themselves.

    Closing one ends the request, which closes the database connection (seen
    on PostgreSQL); the test client prevents that only for the closes it makes.
    """

    def setUp(self):
        super().setUp()
        keep = mock.patch.object(connections["default"], "close_if_unusable_or_obsolete")
        keep.start()
        self.addCleanup(keep.stop)


class JsonTextTests(SimpleTestCase):
    def test_the_pieces_join_to_the_indented_document(self):
        document = {
            "text": 'line\nbreak "quoted" \\n é \u2028 {[,]}',
            "number": 3, "decimal": 1.5, "flag": True, "none": None, "": "empty key",
            "empty_list": [], "empty_dict": {}, "names": ["a", "b\nc"],
            "nested": {"a\nb": [1, {"c": [], "d": {}}], "e": [[1, 2], []]},
            "rows": [{"x": "1\n2", "y": [1, 2]}, {}, [], None, "s"],
        }
        expected = json.dumps(document, indent=2, ensure_ascii=False)
        self.assertEqual("".join(ie._json_export_text(document.items())), expected)
        # A list given lazily is written the same way.
        lazy = ((k, iter(v) if isinstance(v, list) else v) for k, v in document.items())
        self.assertEqual("".join(ie._json_export_text(lazy)), expected)


class SpooledExportTests(_ResponseFixture):
    def setUp(self):
        super().setUp()
        self.refs = self.build_rich_board()
        Swimlane.objects.filter(pk=self.lane_a.pk).update(contact_email=CONTACT, notes="line 1\nline 2")

    def _get(self, fmt="json", client=None):
        cache.clear()
        return (client or self.client).get(f"/api/v1/boards/{self.board.pk}/export/", {"format": fmt})

    def _attach(self):
        CardAttachment.objects.create(
            card=self.refs["a"], file=ContentFile(b"file-3357", name="a.txt"), filename="a.txt", size=9,
            uploaded_by=self.owner,
        )

    def test_small_and_large_exports_send_the_same_document_and_headers(self):
        document = ie._json_export_document(self.board, "admin").payload
        expected = json.dumps(document, indent=2, ensure_ascii=False).encode("utf-8")
        self.assertEqual(document["deleted_card_history"][0]["card_uid"], self.refs["deleted_uid"])
        with mock.patch.object(ie, "_export_timestamp", return_value="20261201-1030"):
            whole = self._get()
            with _streamed():
                streamed = self._get()
        self.assertFalse(whole.streaming)
        self.assertTrue(streamed.streaming)
        self.assertEqual(whole.content, expected)
        self.assertEqual(streamed.getvalue(), expected)
        self.assertEqual(streamed["Content-Length"], str(len(expected)))
        # Only the large one asks nginx not to buffer it.
        self.assertEqual(dict(streamed.items()), {**dict(whole.items()), "X-Accel-Buffering": "no"})
        self.assertEqual(streamed["Cache-Control"], "no-store")
        self.assertEqual(streamed["Content-Type"], "application/json")
        self.assertEqual(
            streamed["Content-Disposition"], 'attachment; filename="export-2413-20261201-1030.json"',
        )
        self.assertEqual(
            list(BoardExportLog.objects.values_list("export_format", "row_count")), [("json", 4), ("json", 4)],
        )

    def test_a_viewer_gets_no_admin_only_lane_fields_either_way(self):
        viewer = User.objects.create_user(username="viewer-3357", password="pw-3357-x")
        BoardMembership.objects.create(board=self.board, user=viewer, role="viewer")
        field = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name="Hidden field 3357", field_type="text", is_admin_only=True,
        )
        SwimlaneCustomFieldValue.objects.create(swimlane=self.lane_a, field_definition=field, value="hidden-value-3357")
        hidden = (CONTACT.encode(), b"Hidden field 3357", b"hidden-value-3357")

        def documents():
            whole = self._get().content
            with _streamed():
                streamed = self._get().getvalue()
                archive = zipfile.ZipFile(io.BytesIO(self._get("zip").getvalue()))
            return whole, streamed, archive.read("board.json")

        for document in documents():
            for text in hidden:
                self.assertIn(text, document)
        self.client.force_authenticate(viewer)
        whole, streamed, archived = documents()
        for document in (whole, streamed, archived):
            for text in hidden:
                self.assertNotIn(text, document)
            self.assertNotIn("notes", json.loads(document)["swimlanes"][0])
        self.assertEqual(streamed, whole)

    def test_an_error_part_way_is_a_500_and_closes_the_file(self):
        original, recorder = ie._iter_export_cards, _SpoolRecorder()

        def failing(queryset):
            for i, card in enumerate(original(queryset)):
                if i == 2:
                    raise RuntimeError("db gone")
                yield card

        self.client.raise_request_exception = False
        for fmt in ("json", "zip"):
            with (
                self.subTest(fmt), _streamed(), recorder.patch(),
                mock.patch.object(ie, "_JSON_EXPORT_WRITE_CHARS", 1),
                mock.patch.object(ie, "_iter_export_cards", failing),
            ):
                self.assertEqual(self._get(fmt).status_code, 500)
        self.assertEqual([spool.closed for spool in recorder.opened], [True, True])
        self.assertFalse(BoardExportLog.objects.exists())

    def test_the_file_is_closed_when_the_audit_row_cannot_be_written(self):
        recorder = _SpoolRecorder()
        self.client.raise_request_exception = False
        for fmt in ("json", "zip"):
            with (
                self.subTest(fmt), _streamed(), recorder.patch(),
                mock.patch.object(BoardExportLog.objects, "create", side_effect=RuntimeError("db gone")),
            ):
                self.assertEqual(self._get(fmt).status_code, 500)
        self.assertEqual([spool.closed for spool in recorder.opened], [True, True])

    def test_the_file_is_closed_once_the_response_is(self):
        recorder = _SpoolRecorder()
        with recorder.patch():
            self._get()
            self.assertTrue(recorder.opened[-1].closed, "a small export is read and closed at once")
            with _streamed():
                for fmt in ("json", "zip"):
                    with self.subTest(fmt):
                        read = self._get(fmt)
                        self.assertFalse(recorder.opened[-1].closed)
                        read.getvalue()
                        read.close()
                        self.assertTrue(recorder.opened[-1].closed)
                        # A client that leaves before the first byte.
                        self._get(fmt).close()
                        self.assertTrue(recorder.opened[-1].closed)

    def test_a_refused_archive_closes_the_file(self):
        self._attach()
        recorder = _SpoolRecorder()
        with recorder.patch(), mock.patch.object(ie._archive, "export_files_max_bytes", return_value=1):
            response = self._get("zip")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["code"], "export_too_large")
        self.assertEqual([spool.closed for spool in recorder.opened], [True])

    def test_an_archive_holds_the_same_document(self):
        self._attach()
        with _streamed():
            archive = zipfile.ZipFile(io.BytesIO(self._get("zip").getvalue()))
        self.assertIsNone(archive.testzip())
        document = ie._json_export_document(self.board, "admin", with_files=True).payload
        self.assertEqual(
            archive.read("board.json"), json.dumps(document, indent=2, ensure_ascii=False).encode("utf-8"),
        )

    def test_queries_grow_by_a_constant_per_chunk_of_cards(self):
        def count():
            board = Board.objects.get(pk=self.board.pk)  # nothing prefetched yet
            with mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", 4), CaptureQueriesContext(connection) as ctx:
                ie._write_json_export(board, "admin", io.BytesIO())
            return len(ctx.captured_queries)

        def add(n):
            for i in range(n):
                card = self._card(f"More {i}", self.doing, self.lane_b, 5)
                CardComment.objects.create(card=card, author=self.owner, body="b")
                self._move(card, self.done, 40)

        add(4)  # 8 cards, two chunks
        counts = [count()]
        for _ in range(3):
            add(4)
            counts.append(count())
        steps = {b - a for a, b in zip(counts, counts[1:])}
        self.assertEqual(len(steps), 1, counts)
        add(1)  # one more card, and one more chunk for it
        one_more = count()
        add(3)  # the same chunk, now full
        self.assertEqual(count(), one_more)


class DeletedHistoryOrderTests(_Fixture):
    def test_cards_with_the_same_first_timestamp_keep_one_order_at_any_chunk_size(self):
        for uid, minutes in (("later", 9), ("tie-b", 5), ("tie-a", 5), ("solo", 1)):
            for step in range(3):
                row = CardMovement.objects.create(
                    board=self.board, card=None, card_uid=uid, card_title=f"{uid} {step}",
                    from_column=self.todo, to_column=self.doing,
                )
                CardMovement.objects.filter(pk=row.pk).update(moved_at=_at(minutes + step))
        # Only an activity, tied with the two above: it follows them.
        CardActivity.objects.create(
            board=self.board, card=None, card_uid="tie-act", card_title="t",
            event_type=CardActivity.EventType.TITLE_CHANGE, from_value="a", to_value="b",
        )
        CardActivity.objects.filter(card_uid="tie-act").update(created_at=_at(5))
        expected = list(ie._deleted_card_history_export(self.board))
        self.assertEqual([e["card_uid"] for e in expected], ["solo", "tie-b", "tie-a", "tie-act", "later"])
        self.assertEqual(expected[0]["card_title"], "solo 2")
        for size in range(1, 14):
            with self.subTest(size), mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", size):
                self.assertEqual(list(ie._deleted_card_history_export(self.board)), expected)
                self.assertEqual(
                    [e["card_uid"] for e in list(ie._deleted_card_history_export(self.board, {"tie-b", "later"}))],
                    ["solo", "tie-a", "tie-act"],
                )


class PeakMemoryTests(_Fixture):
    """The peak follows the chunk, not the board. Bounds are ratios, well inside what was measured."""

    def _fill(self, n):
        Card.objects.bulk_create(
            Card(
                board=self.board, column=self.todo, swimlane=self.lane_a, title=f"Card {i}",
                description="d" * 2000, created_by=self.owner, position=i,
            )
            for i in range(n)
        )
        cards = list(self.board.cards.order_by("-id")[:n])
        CardComment.objects.bulk_create(
            CardComment(card=card, author=self.owner, body="b" * 2000) for card in cards for _ in range(3)
        )
        CardMovement.objects.bulk_create(
            CardMovement(
                board=self.board, card=None, card_uid=f"gone-{card.pk}", card_title="Gone",
                from_column=self.todo, to_column=self.doing, moved_by=self.owner, notes="n" * 400,
            )
            for card in cards for _ in range(3)
        )

    def _peak(self, build):
        gc.collect()
        tracemalloc.start()
        try:
            build()
            return tracemalloc.get_traced_memory()[1]
        finally:
            tracemalloc.stop()

    def _export(self):
        # Below what one export here writes, so the text is on disk.
        with tempfile.SpooledTemporaryFile(max_size=1024) as out:
            ie._write_json_export(self.board, "admin", out)

    def _whole(self):
        json.dumps(ie._json_export_document(self.board, "admin").payload, indent=2, ensure_ascii=False).encode()

    def test_a_written_card_does_not_wait_for_the_cycle_collector(self):
        self._fill(30)
        lane_field = SwimlaneCustomFieldDefinition.objects.create(board=self.board, name="Owner", field_type="text")
        SwimlaneCustomFieldValue.objects.create(swimlane=self.lane_a, field_definition=lane_field, value="v")
        for i, card in enumerate(self.board.cards.all()[:5]):
            self._block(card, 10)
            CardExternalRef.objects.create(card=card, provider="gitlab", ref=f"!{i}", url="https://example.com/x")
            CardAttachment.objects.create(
                card=card, file=ContentFile(b"file %d" % i, name="a.txt"), filename="a.txt", size=6,
                uploaded_by=self.owner,
            )
        del card
        kinds = (Card, CardComment, CardMovement, CardBlock, CardAttachment, CardExternalRef, SwimlaneCustomFieldValue)

        def alive():
            # type(), not isinstance(): the live set can hold a weakref.proxy whose referent is
            # gone, and isinstance() reads its __class__, which raises ReferenceError.
            return collections.Counter(type(obj).__name__ for obj in gc.get_objects() if issubclass(type(obj), kinds))

        # Once first: what the export prefetches on the board itself stays on it.
        ie._write_json_export(self.board, "admin", io.BytesIO())
        gc.collect()
        before = alive()
        gc.disable()
        self.addCleanup(gc.enable)
        with tempfile.SpooledTemporaryFile() as out, mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", 7):
            count, files = ie._write_json_export(self.board, "admin", out, with_files=True)
        # ``files`` is still held here, as the archive response holds it.
        self.assertEqual((count, len(files)), (30, 5))
        self.assertEqual(alive(), before)

    def test_peak_is_bounded_by_the_chunk(self):
        with mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", 25):
            self._fill(120)
            self._export()  # warm: imports and caches are not the export's
            small = self._peak(self._export)
            self._fill(360)
            large, whole = self._peak(self._export), self._peak(self._whole)
        # Four times the board: far less than four times the peak.
        self.assertLess(large, small * 2, (small, large, whole))
        self.assertLess(large, whole / 4, (small, large, whole))


class AsgiExportTests(_ResponseFixture):
    """Under daphne: read a piece at a time, and closed after."""

    def setUp(self):
        super().setUp()
        self.build_rich_board()
        self.url = f"/api/v1/boards/{self.board.pk}/export/"

    def test_the_file_is_sent_a_piece_at_a_time_and_then_closed(self):
        client, recorder = AsyncClient(), _SpoolRecorder()
        client.force_login(self.owner)

        async def read():
            response = await client.get(self.url, {"format": "json"})
            self.assertTrue(response.is_async)
            pieces = [piece async for piece in response.streaming_content]
            response.close()
            return response, pieces

        with _streamed(), recorder.patch(), mock.patch.object(ie, "_EXPORT_SEND_BYTES", 512):
            response, pieces = async_to_sync(read)()
        self.assertGreater(len(pieces), 3)
        self.assertEqual({len(piece) for piece in pieces[:-1]}, {512})
        self.assertEqual(int(response["Content-Length"]), sum(map(len, pieces)))
        self.assertEqual(json.loads(b"".join(pieces))["name"], self.board.name)
        self.assertEqual([spool.closed for spool in recorder.opened], [True])

    def _scope(self, fmt="json"):
        self.client.force_login(self.owner)
        cookie = self.client.cookies[settings.SESSION_COOKIE_NAME].value
        return {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET", "scheme": "http",
            "path": self.url, "raw_path": self.url.encode(), "root_path": "",
            "query_string": f"format={fmt}".encode(),
            "headers": [(b"host", b"testserver"), (b"cookie", f"{settings.SESSION_COOKIE_NAME}={cookie}".encode())],
            "client": ("127.0.0.1", 1), "server": ("testserver", 80),
        }

    def _export_left_early(self, fmt, target, name):
        """Request an export, and disconnect inside the call to ``name``.

        Returns whether the file was closed, whether anything still referred to
        it, and what was sent. Automatic garbage collection is off, so a file
        that only the cycle collector would free is still referred to.
        """
        scope, recorder, sent, loops, left = self._scope(fmt), _SpoolRecorder(), [], [], []
        original = getattr(target, name)

        async def settle():
            left[0].set()
            # Ample turns for the handler to see the disconnect and cancel the request.
            for _ in range(100):
                await asyncio.sleep(0)

        def leaving(*args, **kwargs):
            result = original(*args, **kwargs)
            asyncio.run_coroutine_threadsafe(settle(), loops[0]).result(10)
            return result

        async def run():
            loops.append(asyncio.get_running_loop())
            left.append(asyncio.Event())
            requests = iter([{"type": "http.request", "body": b"", "more_body": False}])

            async def receive():
                for message in requests:
                    return message
                await left[0].wait()
                return {"type": "http.disconnect"}

            async def send(message):
                sent.append(message)

            # ``handle``: see test_a_disconnect_part_way_closes_the_file.
            await ClientDisconnectSignal(ASGIHandler().handle)(scope, receive, send)

        cache.clear()
        gc.collect()
        gc.disable()
        try:
            with _streamed(), recorder.patch(), mock.patch.object(target, name, leaving):
                async_to_sync(run)()
            closed = [spool.closed for spool in recorder.opened]
            refs = [weakref.ref(spool) for spool in recorder.opened]
            recorder.opened.clear()
            return closed, [ref() is not None for ref in refs], sent
        finally:
            gc.enable()

    def test_a_disconnect_during_the_build_closes_the_file(self):
        for fmt in ("json", "zip"):
            with self.subTest(fmt):
                closed, _, sent = self._export_left_early(fmt, ie, "_write_json_export")
                self.assertEqual((closed, sent), ([True], []))
        # The data was read, so both are in the export history.
        self.assertEqual(BoardExportLog.objects.count(), 2)

    def test_a_disconnect_after_the_last_check_frees_the_file(self):
        """The response is dropped unread, so nothing may keep it, or its file, alive."""
        for fmt in ("json", "zip"):
            with self.subTest(fmt):
                _, referred_to, sent = self._export_left_early(fmt, ie, "_unless_client_left")
                self.assertEqual((referred_to, sent), ([False], []))

    def test_a_disconnect_part_way_closes_the_file(self):
        recorder, scope = _SpoolRecorder(), self._scope()
        sent, open_when_left = [], []

        async def leave_after_the_first_piece():
            left = asyncio.Event()
            requests = iter([{"type": "http.request", "body": b"", "more_body": False}])

            async def receive():
                for message in requests:
                    return message
                await left.wait()
                return {"type": "http.disconnect"}

            async def send(message):
                sent.append(message)
                if message["type"] == "http.response.body" and not left.is_set():
                    open_when_left.append(not recorder.opened[0].closed)
                    left.set()

            # ``handle``, not the application call: that runs the view on a
            # thread of its own, which cannot see this test's transaction.
            await ASGIHandler().handle(scope, receive, send)

        # One byte a piece: far more pieces than can leave before the disconnect is seen.
        with _streamed(), recorder.patch(), mock.patch.object(ie, "_EXPORT_SEND_BYTES", 1):
            async_to_sync(leave_after_the_first_piece)()
        self.assertEqual(sent[0]["status"], 200)
        size = int(dict(sent[0]["headers"])[b"Content-Length"])
        self.assertLess(len(sent) - 1, size, "the body must not be sent to its end")
        self.assertTrue(all(message["more_body"] for message in sent[1:]), "the body must not end normally")
        self.assertEqual(open_when_left, [True])
        self.assertEqual([spool.closed for spool in recorder.opened], [True])

    def test_a_read_error_after_the_start_cancels_instead_of_finishing(self):
        client, recorder = AsyncClient(), _SpoolRecorder()
        client.force_login(self.owner)

        async def read():
            response = await client.get(self.url, {"format": "json"})
            recorder.opened[0].close()  # the next read fails
            try:
                async for _ in response.streaming_content:
                    pass
            except asyncio.CancelledError:
                return True
            return False

        with (
            _streamed(), recorder.patch(), self.assertLogs("boards.views.import_export", "ERROR") as logs,
        ):
            self.assertTrue(async_to_sync(read)())
        self.assertIn(f"JSON export of board {self.board.pk} failed", logs.output[0])

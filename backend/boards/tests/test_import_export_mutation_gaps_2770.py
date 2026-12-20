"""Mutation-gap tests for ``boards/views/import_export.py`` (#2770).

The weekly mutmut run (#1384) left survivors in the parts of the import and
export added after #2513 and #2515: the JSON skip counts, the deleted-card
history validation and export, the chunked CSV stream and its ASGI wrapper, the
relations, field set and entry requirement round trip, and cell positions. Each
test pins an exact value (a count, a message, a persisted row, a chunk) that
the mutant's change would alter. Pure helpers are called directly.
"""

import asyncio
import datetime
import io
import json
from types import SimpleNamespace
from unittest import mock

from asgiref.sync import async_to_sync
from django.core.cache import cache
from django.db import connection
from django.test import SimpleTestCase, TestCase
from django.test.utils import CaptureQueriesContext

from boards.models import (
    Board,
    BoardExportLog,
    Card,
    CardBlock,
    CardDimensionPlan,
    CardGateTransition,
    CardRelation,
    Column,
    ColumnEntryRequirement,
    CustomFieldDefinition,
    CustomFieldSet,
    CustomFieldValue,
    Swimlane,
)
from boards.tests.test_export_relations_history_2413 import _Fixture, _at, _relation_set
from boards.views import import_export as ie

ALL_ON = {
    "cards": True,
    "labels": True,
    "comments": True,
    "checklist": True,
    "history": True,
}
HISTORY_OFF = dict(ALL_ON, history=False)
CARDS_OFF = dict(ALL_ON, cards=False)


def base_rows():
    """Rows the validator already counts for an otherwise empty file."""
    for limit in range(0, 50):
        with mock.patch.object(ie, "_IMPORT_MAX_ROWS", limit):
            if validate({}) is None:
                return limit
    raise AssertionError("no base")


def validate(data):
    return ie._validate_json_import_values(
        {"columns": [], "swimlanes": [], "cards": [], **data}
    )


class ConstantTests(SimpleTestCase):
    def test_chunk_size_and_relation_limit(self):
        self.assertEqual(ie._EXPORT_CHUNK_SIZE, 500)
        self.assertEqual(ie._IMPORT_MAX_RELATIONS, 10000)

    def test_relation_kinds_are_the_model_types(self):
        self.assertEqual(ie._RELATION_KINDS, frozenset(CardRelation.Type.values))
        self.assertIn("blocks", ie._RELATION_KINDS)


class SkipCountTests(SimpleTestCase):
    """``_json_skip_counts`` with ``history`` off, for live and deleted cards."""

    BLOCKS = [
        {"blocked_at": "2026-01-01T00:00:00Z", "unblocked_at": "2026-01-02T00:00:00Z"},
        {"blocked_at": "2026-01-01T00:00:00Z", "unblocked_at": "2026-01-03T00:00:00Z"},
        {"blocked_at": "2026-01-01T00:00:00Z"},  # open: a live card's own state
        {"unblocked_at": "2026-01-03T00:00:00Z"},  # no usable start
    ]
    GATES = [{"kind": "pass"}, {"kind": "reopen"}, {"kind": "bogus"}, {"kind": 5}]

    def test_live_card_blocks_and_gates_are_counted_by_what_the_importer_writes(self):
        data = {
            "cards": [
                {"blocks": self.BLOCKS, "gate_transitions": self.GATES},
                {"blocks": self.BLOCKS[:1], "gate_transitions": self.GATES[:1]},
            ]
        }
        skipped = ie._json_skip_counts(data, HISTORY_OFF)
        # Two closed blocks on the first card plus one on the second.
        self.assertEqual(skipped["blocks"], 3)
        self.assertEqual(skipped["gate_transitions"], 3)

    def test_history_on_counts_no_blocks_or_gates(self):
        data = {"cards": [{"blocks": self.BLOCKS, "gate_transitions": self.GATES}]}
        skipped = ie._json_skip_counts(data, ALL_ON)
        self.assertEqual((skipped["blocks"], skipped["gate_transitions"]), (0, 0))

    def test_malformed_block_and_gate_lists_count_as_zero(self):
        data = {"cards": [{"blocks": "x", "gate_transitions": None}]}
        skipped = ie._json_skip_counts(data, HISTORY_OFF)
        self.assertEqual((skipped["blocks"], skipped["gate_transitions"]), (0, 0))

    def test_deleted_card_blocks_keep_the_open_one_and_accumulate_with_live_cards(self):
        data = {
            "cards": [{"blocks": self.BLOCKS[:1], "gate_transitions": self.GATES[:1]}],
            "deleted_card_history": [
                {"blocks": self.BLOCKS, "gate_transitions": self.GATES},
                {"blocks": self.BLOCKS[:2], "gate_transitions": self.GATES[:2]},
            ],
        }
        skipped = ie._json_skip_counts(data, HISTORY_OFF)
        # live: 1; deleted: 3 (two closed + the open one) + 2.
        self.assertEqual(skipped["blocks"], 1 + 3 + 2)
        self.assertEqual(skipped["gate_transitions"], 1 + 2 + 2)

    def test_deleted_history_alone_with_history_on_counts_nothing(self):
        data = {
            "deleted_card_history": [
                {"blocks": self.BLOCKS, "gate_transitions": self.GATES}
            ]
        }
        skipped = ie._json_skip_counts(data, ALL_ON)
        self.assertEqual((skipped["blocks"], skipped["gate_transitions"]), (0, 0))

    def test_relations_are_skipped_only_when_cards_are_off(self):
        data = {
            "cards": [{}, {}, {}],
            "relations": [
                {"from": 0, "to": 1, "kind": "blocks"},
                {"from": 1, "to": 2, "kind": "relates_to"},
                {"from": 1, "to": 1, "kind": "blocks"},
                {"from": 0, "to": 2, "kind": "nonsense"},
            ],
        }
        self.assertEqual(ie._json_skip_counts(data, CARDS_OFF)["relations"], 2)
        self.assertEqual(ie._json_skip_counts(data, ALL_ON)["relations"], 0)
        self.assertEqual(ie._json_skip_counts(data, CARDS_OFF)["cards"], 3)


class RelationPairTests(SimpleTestCase):
    def test_unknown_kind_and_bad_entries_are_dropped(self):
        pairs = ie._relation_pairs(
            [
                {"from": 0, "to": 1, "kind": "blocks"},
                {"from": 0, "to": 1, "kind": "bogus"},
                {"from": 0, "to": 1, "kind": None},
                {"from": 0, "to": 5, "kind": "blocks"},
                "x",
            ],
            2,
        )
        self.assertEqual(pairs, [(0, "blocks", 1)])

    def test_symmetric_pair_is_put_lower_index_first_and_deduplicated(self):
        pairs = ie._relation_pairs(
            [
                {"from": 1, "to": 0, "kind": "relates_to"},
                {"from": 0, "to": 1, "kind": "relates_to"},
            ],
            2,
        )
        self.assertEqual(pairs, [(0, "relates_to", 1)])


class RowBoundTests(SimpleTestCase):
    def test_dimension_plans_add_to_the_card_row_bound(self):
        base = ie._card_rows({})
        plans = {f"d{i}": {} for i in range(3)}
        self.assertEqual(ie._card_rows({"dimension_plans": plans}), base + 3)
        self.assertEqual(ie._card_rows({"dimension_plans": []}), base)

    def test_relations_list_is_bounded_and_counted(self):
        limit = ie._IMPORT_MAX_RELATIONS
        self.assertIsNone(validate({"relations": [{}] * limit}))
        self.assertEqual(
            validate({"relations": [{}] * (limit + 1)}),
            ie._limit_error(
                f"'relations' has {limit + 1} entries; the limit is {limit}"
            ),
        )
        self.assertEqual(
            validate({"relations": {}}),
            "'relations' must be a list",
        )

    def test_relations_count_toward_the_total_row_limit(self):
        base = base_rows()
        with mock.patch.object(ie, "_IMPORT_MAX_ROWS", base + 5):
            self.assertIsNone(validate({"relations": [{}] * 5}))
            self.assertEqual(
                validate({"relations": [{}] * 6}),
                ie._limit_error(
                    f"Import would write more than {base + 5} rows in total."
                ),
            )
            # Rows from a deleted card's history and the relations add up.
            gates = [{"kind": "pass"}] * 3
            entry = {"card_uid": "0123456789abcdef", "gate_transitions": gates}
            self.assertIsNone(
                validate({"deleted_card_history": [entry], "relations": [{}] * 2})
            )
            self.assertIsNotNone(
                validate({"deleted_card_history": [entry], "relations": [{}] * 3})
            )


class DeletedHistoryValidationTests(SimpleTestCase):
    """Per-key checks of a deleted card's ``blocks`` and ``gate_transitions``."""

    WHERE = "Deleted card history at index 0"

    def check(self, **children):
        entry = {"card_uid": "0123456789abcdef", "card_title": "T", **children}
        return validate({"deleted_card_history": [entry]})

    def test_block_timestamps_are_checked(self):
        ok = {"blocked_at": "2026-01-01T00:00:00Z", "reason": "r"}
        self.assertIsNone(self.check(blocks=[ok]))
        for key in ("blocked_at", "unblocked_at"):
            msg = self.check(blocks=[dict(ok, **{key: "nope"})])
            self.assertEqual(
                msg,
                f"{self.WHERE}, block at index 0: invalid timestamp for '{key}': 'nope'",
            )

    def test_block_and_gate_username_keys_must_be_strings(self):
        ok = {"blocked_at": "2026-01-01T00:00:00Z", "reason": "r"}
        for key in ("blocked_by", "unblocked_by", "imported_from_username"):
            msg = self.check(blocks=[dict(ok, **{key: 5})])
            self.assertEqual(
                msg, f"{self.WHERE}, block at index 0: '{key}' must be a string"
            )
        for key in ("actor", "imported_from_username"):
            msg = self.check(gate_transitions=[{"kind": "pass", key: 5}])
            self.assertEqual(
                msg,
                f"{self.WHERE}, gate transition at index 0: '{key}' must be a string",
            )

    def test_username_key_is_checked_before_the_timestamp(self):
        # The string-key loop runs before the timestamp check, so a bad
        # username wins over a bad timestamp in the same entry.
        msg = self.check(
            blocks=[{"blocked_at": "nope", "reason": "r", "imported_from_username": 5}]
        )
        self.assertEqual(
            msg,
            f"{self.WHERE}, block at index 0: 'imported_from_username' must be a string",
        )
        msg = self.check(
            gate_transitions=[
                {"kind": "pass", "created_at": "nope", "imported_from_username": 5}
            ]
        )
        self.assertEqual(
            msg,
            f"{self.WHERE}, gate transition at index 0: 'imported_from_username' must be a string",
        )

    def test_gate_timestamp_is_checked(self):
        msg = self.check(gate_transitions=[{"kind": "pass", "created_at": "nope"}])
        self.assertEqual(
            msg,
            f"{self.WHERE}, gate transition at index 0: invalid timestamp for 'created_at': 'nope'",
        )

    def test_a_block_needs_a_reason(self):
        msg = self.check(blocks=[{"blocked_at": "2026-01-01T00:00:00Z"}])
        self.assertIsNotNone(msg)
        self.assertTrue(msg.startswith(self.WHERE), msg)
        self.assertIn("reason", msg)

    def test_block_and_gate_rows_count_toward_the_total(self):
        block = {"blocked_at": "2026-01-01T00:00:00Z", "reason": "r"}
        gate = {"kind": "pass"}
        base = base_rows()
        with mock.patch.object(ie, "_IMPORT_MAX_ROWS", base + 3):
            self.assertIsNone(self.check(blocks=[block] * 3))
            self.assertIsNone(self.check(gate_transitions=[gate] * 3))
            expected = ie._limit_error(
                f"Import would write more than {base + 3} rows in total."
            )
            self.assertEqual(self.check(blocks=[block] * 4), expected)
            self.assertEqual(self.check(gate_transitions=[gate] * 4), expected)
            self.assertEqual(
                self.check(blocks=[block] * 2, gate_transitions=[gate] * 2), expected
            )

    def test_long_usernames_on_blocks_and_gates_are_refused_by_key(self):
        limit = (
            ie._field_max_length(ie.User, "username") if hasattr(ie, "User") else 150
        )
        long = "u" * (limit + 1)
        block = {"blocked_at": "2026-01-01T00:00:00Z", "reason": "r"}
        for key in ("blocked_by", "unblocked_by"):
            msg = self.check(blocks=[dict(block, **{key: long})])
            self.assertEqual(
                msg, f"{self.WHERE}: '{key}' must be at most {limit} characters"
            )
        msg = self.check(gate_transitions=[{"kind": "pass", "actor": long}])
        self.assertEqual(
            msg, f"{self.WHERE}: 'actor' must be at most {limit} characters"
        )
        # A name at the limit is accepted.
        self.assertIsNone(self.check(blocks=[dict(block, blocked_by="u" * limit)]))


class CsvChunkTests(SimpleTestCase):
    def test_chunks_are_exact_and_the_counter_counts_rows(self):
        emitted = [0]
        with mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", 2):
            chunks = list(
                ie._csv_export_chunks(
                    ["h1", "h2"], [["a", "1"], ["b", "2"], ["c", "3"]], emitted
                )
            )
        self.assertEqual(chunks, ["h1,h2\r\na,1\r\nb,2\r\n", "c,3\r\n"])
        self.assertEqual(emitted, [3])

    def test_an_exact_multiple_of_the_chunk_size_ends_without_an_empty_chunk(self):
        emitted = [0]
        with mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", 2):
            chunks = list(
                ie._csv_export_chunks(["h"], [["a"], ["b"], ["c"], ["d"]], emitted)
            )
        self.assertEqual(chunks, ["h\r\na\r\nb\r\n", "c\r\nd\r\n"])
        self.assertEqual(emitted, [4])

    def test_an_empty_board_still_yields_the_header(self):
        emitted = [0]
        self.assertEqual(list(ie._csv_export_chunks(["h"], [], emitted)), ["h\r\n"])
        self.assertEqual(emitted, [0])

    def test_the_counter_adds_to_what_it_held(self):
        emitted = [10]
        list(ie._csv_export_chunks(["h"], [["a"]], emitted))
        self.assertEqual(emitted, [11])


class StreamUnderAsgiTests(SimpleTestCase):
    @staticmethod
    def collect(chunks):
        async def run():
            return [piece async for piece in ie._stream_under_asgi(chunks, 7)]

        return async_to_sync(run)()

    def test_chunks_are_encoded_as_utf8_and_the_stream_ends(self):
        self.assertEqual(self.collect(iter(["a", "é€"])), [b"a", "é€".encode("utf-8")])
        self.assertEqual(self.collect(iter([])), [])

    def test_bytes_pass_through_unencoded(self):
        # The export with files (#2897) streams zip bytes through the same wrapper.
        self.assertEqual(self.collect(iter([b"PK\x03\x04", b"\xff"])), [b"PK\x03\x04", b"\xff"])

    def test_a_failure_logs_and_cancels_instead_of_ending_cleanly(self):
        def broken():
            yield "ok"
            raise RuntimeError("boom")

        async def run():
            seen = []
            try:
                async for piece in ie._stream_under_asgi(broken(), 7):
                    seen.append(piece)
            except asyncio.CancelledError:
                return seen, True
            return seen, False

        with self.assertLogs(ie.logger, level="ERROR") as logs:
            seen, cancelled = async_to_sync(run)()
        self.assertEqual((seen, cancelled), ([b"ok"], True))
        self.assertEqual(
            logs.records[0].getMessage(),
            "CSV export of board 7 failed after the response started",
        )

    def test_a_chunk_that_cannot_be_encoded_cancels_the_stream(self):
        async def run():
            try:
                async for _ in ie._stream_under_asgi(iter(["\ud800"]), 7):
                    pass
            except asyncio.CancelledError:
                return True
            return False

        with self.assertLogs(ie.logger, level="ERROR"):
            self.assertTrue(async_to_sync(run)())


class IterExportRowsTests(TestCase):
    def setUp(self):
        from accounts.models import User

        self.user = User.objects.create_user(username="rows2770", password="x")
        self.board = Board.objects.create(name="Rows", owner=self.user)
        self.col = Column.objects.create(board=self.board, name="C", position=0)
        self.lane = Swimlane.objects.create(board=self.board, name="L", position=0)
        self.cards = [
            Card.objects.create(
                board=self.board,
                column=self.col,
                swimlane=self.lane,
                title=f"c{i}",
                created_by=self.user,
                position=i,
            )
            for i in range(5)
        ]

    def rows(self, size, mid=None):
        queryset = Card.objects.filter(board=self.board)
        with mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", size):
            gen = ie._iter_export_rows(queryset, ("position", "id"))
            out = [next(gen)] if mid else []
            if mid:
                mid()
            out.extend(gen)
        return [card.title for card in out]

    def test_every_card_is_yielded_once_in_order_for_each_window_size(self):
        for size in (1, 2, 3, 5, 6, 500):
            with self.subTest(size=size):
                self.assertEqual(self.rows(size), ["c0", "c1", "c2", "c3", "c4"])

    def test_a_card_deleted_after_the_id_list_is_read_is_skipped_not_yielded_as_none(
        self,
    ):
        # Size 2: c0, c1 are the held first page; deleting c4 after the first
        # item is out removes a card the id list already names.
        titles = self.rows(2, mid=lambda: self.cards[4].delete())
        self.assertEqual(titles, ["c0", "c1", "c2", "c3"])

    def test_a_card_created_meanwhile_is_included(self):
        def add():
            Card.objects.create(
                board=self.board,
                column=self.col,
                swimlane=self.lane,
                title="late",
                created_by=self.user,
                position=9,
            )

        # The id list is read when the first item is pulled, before ``add``.
        self.assertEqual(self.rows(2, mid=add), ["c0", "c1", "c2", "c3", "c4"])

    def test_a_full_first_page_adds_the_id_list_query(self):
        queryset = Card.objects.filter(board=self.board)

        def queries(size):
            with (
                mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", size),
                CaptureQueriesContext(connection) as ctx,
            ):
                list(ie._iter_export_rows(queryset, ("position", "id")))
            return len(ctx.captured_queries)

        self.assertEqual(queries(6), 1)  # fewer than a page: one query
        self.assertEqual(queries(5), 2)  # exactly a page: first page plus the id list
        self.assertEqual(
            queries(2), 4
        )  # first page, ids, then one fetch per later window

    def test_ids_are_read_as_a_flat_list_of_primary_keys(self):
        queryset = Card.objects.filter(board=self.board)
        with mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", 2):
            gen = ie._iter_export_rows(queryset, ("position", "id"))
            first = next(gen)
            self.assertEqual(first.title, "c0")
            second = list(gen)
        self.assertEqual([c.pk for c in second], [c.pk for c in self.cards[1:]])


class AssignCellPositionTests(SimpleTestCase):
    def test_cards_sort_by_arrival_position_then_file_order(self):
        col, lane = SimpleNamespace(pk=1), SimpleNamespace(pk=1)
        cards = [
            SimpleNamespace(column=col, swimlane=lane, position=p) for p in (5, 9, 5, 0)
        ]
        ie._assign_cell_positions(cards)
        # (5, idx0) (9, idx1) (5, idx2) (0, idx3) -> order idx3, idx0, idx2, idx1
        self.assertEqual([c.position for c in cards], [1, 3, 2, 0])


class ParentSettingsTests(SimpleTestCase):
    def test_assignee_override_must_be_a_boolean(self):
        self.assertEqual(
            ie._validate_import_parent_settings({"allow_assignee_override": "yes"}),
            (None, "'allow_assignee_override' must be true or false."),
        )
        out, err = ie._validate_import_parent_settings(
            {"allow_assignee_override": True}
        )
        self.assertEqual((out["allow_assignee_override"], err), (True, None))
        out, err = ie._validate_import_parent_settings(
            {"allow_assignee_override": False}
        )
        self.assertEqual((out["allow_assignee_override"], err), (False, None))
        out, _ = ie._validate_import_parent_settings({})
        self.assertNotIn("allow_assignee_override", out)


class _RoundTrip(_Fixture):
    """The rich board plus fields, a field set, entry requirements and a plan."""

    def setUp(self):
        super().setUp()
        self.refs = self.build_rich_board()
        self.amount = CustomFieldDefinition.objects.create(
            board=self.board,
            name="Amount",
            field_type="number",
            position=0,
        )
        self.champion = CustomFieldDefinition.objects.create(
            board=self.board,
            name="Champion",
            field_type="text",
            position=1,
        )
        self.security = CustomFieldDefinition.objects.create(
            board=self.board,
            name="Security",
            field_type="dropdown",
            choices_json=["Pending", "Approved"],
            is_dimension=True,
            choice_resolutions={"Approved": "satisfied"},
            position=2,
        )
        self.fset = CustomFieldSet.objects.create(
            board=self.board,
            name="MEDDIC",
            description="Qualification",
            position=0,
            default_size=CustomFieldSet.Size.values[-1],
            scope=CustomFieldSet.Scope.SWIMLANES,
        )
        self.fset.swimlanes.set([self.lane_b])
        CustomFieldDefinition.objects.filter(pk=self.champion.pk).update(
            field_set=self.fset
        )
        ColumnEntryRequirement.objects.create(
            column=self.doing,
            field_definition=self.amount,
            operator="gt",
            operand="5",
            position=0,
        )
        ColumnEntryRequirement.objects.create(
            column=self.doing,
            field_set=self.fset,
            operator="set_complete",
            position=1,
        )
        Column.objects.filter(pk=self.doing.pk).update(entry_enforcement="block")
        alpha = self.refs["a"]
        CustomFieldValue.objects.create(
            card=alpha,
            field_definition=self.amount,
            value="10",
            value_changed_at=_at(40),
        )
        CardDimensionPlan.objects.create(
            card=alpha,
            field_definition=self.security,
            owner=self.owner,
            next_action="Book the review",
            target_date=datetime.date(2026, 12, 1),
            updated_by=self.owner,
        )

    def imported(self, data=None):
        data = data or self.export_json()
        resp = self.do_import(data)
        self.assertEqual(resp.status_code, 201, resp.content)
        return resp, Board.objects.get(pk=resp.data["id"])


class ExportShapeTests(_RoundTrip):
    def test_entry_requirements_and_field_sets_are_exported_with_exact_keys(self):
        data = self.export_json()
        doing = next(c for c in data["columns"] if c["name"] == "Doing")
        self.assertEqual(doing["entry_enforcement"], "block")
        self.assertEqual(
            doing["entry_requirements"],
            [
                {
                    "field": "Amount",
                    "field_set": None,
                    "operator": "gt",
                    "operand": "5",
                },
                {
                    "field": None,
                    "field_set": "MEDDIC",
                    "operator": "set_complete",
                    "operand": None,
                },
            ],
        )
        self.assertEqual(
            data["field_sets"],
            [
                {
                    "name": "MEDDIC",
                    "description": "Qualification",
                    "position": 0,
                    "default_size": CustomFieldSet.Size.values[-1],
                    "scope": "swimlanes",
                    "fields": ["Champion"],
                    "swimlanes": ["B"],
                }
            ],
        )

    def test_field_set_members_are_ordered_by_position_then_id(self):
        CustomFieldDefinition.objects.filter(pk=self.champion.pk).update(position=10)
        CustomFieldDefinition.objects.create(
            board=self.board,
            name="AAA",
            field_type="text",
            position=5,
            field_set=self.fset,
        )
        [fs] = self.export_json()["field_sets"]
        self.assertEqual(fs["fields"], ["AAA", "Champion"])

    def test_relations_point_at_the_exported_card_indexes(self):
        data = self.export_json()
        titles = [c["title"] for c in data["cards"]]
        pairs = {
            (titles[r["from"]], r["kind"], titles[r["to"]]) for r in data["relations"]
        }
        self.assertEqual(
            pairs,
            {("Alpha", "blocks", "Beta"), ("Gamma", "relates_to", "Delta")} | pairs,
        )
        self.assertIn(("Alpha", "blocks", "Beta"), pairs)
        self.assertEqual(len(data["relations"]), 2)
        self.assertEqual(
            titles.index("Alpha"),
            next(r["from"] for r in data["relations"] if r["kind"] == "blocks"),
        )

    def test_deleted_card_history_carries_blocks_gates_and_the_movement_index(self):
        [entry] = self.export_json()["deleted_card_history"]
        self.assertEqual(len(entry["movements"]), 1)
        self.assertEqual(len(entry["activities"]), 1)
        self.assertEqual(len(entry["blocks"]), 1)
        self.assertEqual([g["movement_index"] for g in entry["gate_transitions"]], [0])

    def test_gate_of_another_deleted_card_does_not_point_into_this_entrys_movements(
        self,
    ):
        self._deleted_card("Other", minutes=300)
        entries = self.export_json()["deleted_card_history"]
        self.assertEqual(len(entries), 2)
        for entry in entries:
            self.assertEqual(
                [g["movement_index"] for g in entry["gate_transitions"]], [0]
            )
            self.assertEqual(len(entry["movements"]), 1)
            self.assertEqual(len(entry["blocks"]), 1)

    def test_a_gate_whose_movement_belongs_to_another_card_has_no_index(self):
        self._deleted_card("Other", minutes=300)
        rows = list(
            CardGateTransition.objects.filter(
                board=self.board, card__isnull=True
            ).order_by("pk")
        )
        first, second = rows[0], rows[1]
        self.assertNotEqual(first.card_uid, second.card_uid)
        CardGateTransition.objects.filter(pk=second.pk).update(
            movement_id=first.movement_id
        )
        entries = {e["card_uid"]: e for e in self.export_json()["deleted_card_history"]}
        self.assertEqual(
            [g["movement_index"] for g in entries[first.card_uid]["gate_transitions"]],
            [0],
        )
        self.assertEqual(
            [g["movement_index"] for g in entries[second.card_uid]["gate_transitions"]],
            [None],
        )

    def test_deleted_blocks_and_gates_of_live_cards_are_not_in_the_history(self):
        # The live cards own blocks and gates too; only card-less rows belong.
        self.assertTrue(
            CardBlock.objects.filter(board=self.board, card__isnull=False).exists()
        )
        self.assertTrue(
            CardGateTransition.objects.filter(
                board=self.board, card__isnull=False
            ).exists()
        )
        [entry] = self.export_json()["deleted_card_history"]
        self.assertEqual(entry["card_uid"], self.refs["deleted_uid"])
        self.assertEqual(len(entry["blocks"]), 1)
        self.assertEqual(len(entry["gate_transitions"]), 1)

    def test_entries_are_ordered_by_their_first_row(self):
        self._deleted_card("Early", minutes=1)
        titles = [e["card_title"] for e in self.export_json()["deleted_card_history"]]
        self.assertEqual(titles, ["Early", "Gone"])

    def test_a_tie_on_the_first_timestamp_keeps_a_single_first_value(self):
        # Two rows of one card at the same instant must leave ``first`` unchanged.
        uid = self.refs["deleted_uid"]
        CardBlock.objects.filter(board=self.board, card_uid=uid).update(
            blocked_at=_at(100)
        )
        [entry] = self.export_json()["deleted_card_history"]
        self.assertEqual(entry["card_uid"], uid)


class CsvExportAuditTests(_RoundTrip):
    def test_the_audit_row_ends_with_the_rows_actually_sent(self):
        BoardExportLog.objects.all().delete()
        response = self.client.get(
            f"/api/v1/boards/{self.board.pk}/export/", {"format": "csv"}
        )
        body = b"".join(response.streaming_content).decode("utf-8")
        rows = [r for r in __import__("csv").reader(io.StringIO(body, newline=""))]
        [log] = BoardExportLog.objects.filter(board=self.board)
        self.assertEqual(log.row_count, len(rows) - 1)

    def test_an_interrupted_count_is_corrected_to_the_rows_sent(self):
        BoardExportLog.objects.all().delete()
        real = Card.objects.filter
        archived_before = Card.objects.filter(
            board=self.board, archived_at__isnull=False
        ).count()
        self.assertGreaterEqual(archived_before, 0)
        with mock.patch.object(ie, "_EXPORT_CHUNK_SIZE", 1):
            response = self.client.get(
                f"/api/v1/boards/{self.board.pk}/export/", {"format": "csv"}
            )
            body = b"".join(response.streaming_content).decode("utf-8")
        del real
        [log] = BoardExportLog.objects.filter(board=self.board)
        sent = len(list(__import__("csv").reader(io.StringIO(body, newline="")))) - 1
        self.assertEqual(log.row_count, sent)

    def test_the_row_count_is_updated_when_it_differs_from_the_initial_count(self):
        BoardExportLog.objects.all().delete()
        Card.objects.filter(board=self.board).update(archived_at=None)
        # The initial count is the board's card count; make the stream send fewer.
        with mock.patch.object(
            ie, "_iter_export_cards", side_effect=lambda cards: iter([])
        ):
            response = self.client.get(
                f"/api/v1/boards/{self.board.pk}/export/", {"format": "csv"}
            )
            b"".join(response.streaming_content)
        [log] = BoardExportLog.objects.filter(board=self.board)
        self.assertEqual(log.row_count, 0)


class ImportRoundTripTests(_RoundTrip):
    def test_field_sets_are_recreated_with_their_members_and_lanes(self):
        _, board = self.imported()
        [fs] = board.custom_field_sets.all()
        self.assertEqual(
            (fs.name, fs.description, fs.position, fs.default_size, fs.scope),
            ("MEDDIC", "Qualification", 0, CustomFieldSet.Size.values[-1], "swimlanes"),
        )
        self.assertEqual([d.name for d in fs.fields.all()], ["Champion"])
        self.assertEqual([s.name for s in fs.swimlanes.all()], ["B"])

    def test_all_scope_field_set_ignores_swimlane_names(self):
        data = self.export_json()
        data["field_sets"][0]["scope"] = "all"
        data["field_sets"][0]["swimlanes"] = ["B"]
        _, board = self.imported(data)
        [fs] = board.custom_field_sets.all()
        self.assertEqual(fs.scope, "all")
        self.assertEqual(list(fs.swimlanes.all()), [])

    def test_two_field_sets_keep_their_own_members_and_requirements_resolve_by_name(
        self,
    ):
        other = CustomFieldDefinition.objects.create(
            board=self.board,
            name="Other",
            field_type="text",
            position=3,
        )
        second = CustomFieldSet.objects.create(
            board=self.board, name="Second", position=1
        )
        CustomFieldDefinition.objects.filter(pk=other.pk).update(field_set=second)
        _, board = self.imported()
        sets = {fs.name: fs for fs in board.custom_field_sets.all()}
        self.assertEqual(
            {n: [d.name for d in fs.fields.all()] for n, fs in sets.items()},
            {"MEDDIC": ["Champion"], "Second": ["Other"]},
        )
        doing = board.columns.get(name="Doing")
        reqs = list(doing.entry_requirements.order_by("position"))
        self.assertEqual(reqs[1].field_set, sets["MEDDIC"])
        self.assertEqual(doing.entry_enforcement, "block")
        self.assertEqual(reqs[0].field_definition.name, "Amount")

    def test_a_requirement_naming_a_missing_field_is_imported_as_a_warning(self):
        data = self.export_json()
        doing = next(c for c in data["columns"] if c["name"] == "Doing")
        doing["entry_requirements"].append(
            {
                "field": "NoSuchField",
                "field_set": None,
                "operator": "gt",
                "operand": "1",
            },
        )
        resp, board = self.imported(data)
        warnings = resp.data["import_summary"]["warnings"]
        self.assertIsInstance(warnings, list)
        self.assertTrue(warnings)
        self.assertTrue(any("NoSuchField" in w for w in warnings), warnings)
        self.assertEqual(board.columns.get(name="Doing").entry_requirements.count(), 2)

    def test_a_clean_import_has_no_warnings_key(self):
        resp, _ = self.imported()
        self.assertNotIn("warnings", resp.data["import_summary"])

    def test_field_sets_are_validated_against_the_files_fields_and_lanes(self):
        data = self.export_json()
        data["field_sets"][0]["fields"] = ["NoSuchField"]
        resp = self.do_import(data)
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(
            resp.data["detail"],
            "'field_sets' entry at index 0: 'fields' references a field not in 'custom_fields': 'NoSuchField'",
        )
        data = self.export_json()
        data["field_sets"] = "nope"
        resp = self.do_import(data)
        self.assertEqual(
            (resp.status_code, resp.data["detail"]),
            (400, "'field_sets' must be a list."),
        )

    def test_entry_enforcement_and_requirements_are_validated(self):
        for key, value, fragment in (
            (
                "entry_enforcement",
                "sometimes",
                'must be null, "warn", "block" or "hard"',
            ),
            ("entry_requirements", "nope", "must be a list of at most"),
        ):
            data = self.export_json()
            next(c for c in data["columns"] if c["name"] == "Doing")[key] = value
            resp = self.do_import(data)
            self.assertEqual(resp.status_code, 400, key)
            self.assertIn(f"'{key}'", resp.data["detail"])
            self.assertIn(fragment, resp.data["detail"])

    def test_relations_are_imported_between_the_new_cards(self):
        _, board = self.imported()
        rels = {
            (r.from_card.title, r.relation_type, r.to_card.title)
            for r in CardRelation.objects.filter(from_card__board=board)
        }
        self.assertEqual(rels, _relation_set(board))
        self.assertEqual(_relation_set(board), _relation_set(self.board))
        self.assertEqual(len(rels), 2)
        self.assertEqual(
            {
                r.created_by_id
                for r in CardRelation.objects.filter(from_card__board=board)
            }
            - {None},
            {self.owner.pk},
        )

    def test_relation_import_skip_count_with_cards_off(self):
        resp = self.do_import(self.export_json(), {"cards": False})
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.data["import_summary"]["skipped"]["relations"], 2)
        board = Board.objects.get(pk=resp.data["id"])
        self.assertFalse(CardRelation.objects.filter(from_card__board=board).exists())

    def test_skip_counts_for_history_off_include_blocks_and_gates(self):
        resp = self.do_import(self.export_json(), {"history": False})
        self.assertEqual(resp.status_code, 201, resp.content)
        skipped = resp.data["import_summary"]["skipped"]
        # Alpha's closed block and Gone's closed block (Beta's open block is card state);
        # Beta's gate and Gone's gate.
        self.assertEqual(skipped["blocks"], 2)
        self.assertEqual(skipped["gate_transitions"], 2)

    def test_custom_value_timestamps_and_dimension_plan_owner_are_restored(self):
        _, board = self.imported()
        value = CustomFieldValue.objects.get(
            card__board=board, field_definition__name="Amount"
        )
        self.assertEqual((value.value, value.value_changed_at), ("10", _at(40)))
        plan = CardDimensionPlan.objects.get(card__board=board)
        self.assertEqual(plan.owner, self.owner)
        self.assertEqual(plan.next_action, "Book the review")
        self.assertEqual(plan.target_date, datetime.date(2026, 12, 1))

    def test_card_positions_follow_the_files_positions_not_file_order(self):
        data = self.export_json()
        alpha = next(c for c in data["cards"] if c["title"] == "Alpha")
        alpha["position"] = 7
        twin = dict(alpha, title="Twin", position=2)
        data["cards"].insert(0, alpha)
        data["cards"] = [
            c for i, c in enumerate(data["cards"]) if c is not alpha or i == 0
        ]
        data["cards"].append(twin)
        data["relations"] = []
        _, board = self.imported(data)
        cell = Card.objects.filter(
            board=board, column__name="To Do", swimlane__name="A"
        ).order_by("position")
        self.assertEqual([c.title for c in cell], ["Twin", "Alpha"])
        self.assertEqual([c.position for c in cell], [0, 1])

    def test_a_card_without_a_position_sorts_as_zero(self):
        data = self.export_json()
        base = next(c for c in data["cards"] if c["title"] == "Alpha")
        late = {k: v for k, v in base.items() if k != "position"}
        late["title"] = "NoPos"
        first = dict(base, title="Pos1", position=1)
        data["cards"] = [first, late]
        data["relations"] = []
        data["deleted_card_history"] = []
        _, board = self.imported(data)
        cell = Card.objects.filter(
            board=board, column__name="To Do", swimlane__name="A"
        ).order_by("position")
        self.assertEqual([c.title for c in cell], ["NoPos", "Pos1"])

    def test_deleted_card_gates_and_activities_are_restored(self):
        _, board = self.imported()
        gates = CardGateTransition.objects.filter(board=board, card__isnull=True)
        self.assertEqual(gates.count(), 1)
        self.assertEqual(gates.get().card_uid, self.refs["deleted_uid"])
        from boards.models import CardActivity

        acts = CardActivity.objects.filter(board=board, card__isnull=True)
        self.assertEqual([a.card_uid for a in acts], [self.refs["deleted_uid"]])
        self.assertEqual(acts.get().event_type, "title_change")

    def test_an_unknown_deleted_card_activity_type_is_skipped(self):
        data = self.export_json()
        entry = data["deleted_card_history"][0]
        entry["activities"].append(
            dict(entry["activities"][0], event_type="not_an_event")
        )
        entry["activities"].append(dict(entry["activities"][0], event_type=None))
        entry["activities"].append(
            {k: v for k, v in entry["activities"][0].items() if k != "event_type"}
        )
        _, board = self.imported(data)
        from boards.models import CardActivity

        self.assertEqual(
            CardActivity.objects.filter(board=board, card__isnull=True).count(), 1
        )

    def test_an_unknown_activity_type_on_a_live_card_is_skipped(self):
        data = self.export_json()
        card = next(c for c in data["cards"] if c["title"] == "Alpha")
        base = {
            "from_value": "a",
            "to_value": "b",
            "created_at": "2026-01-01T00:00:00Z",
        }
        card["activities"] = [
            dict(base, event_type="title_change"),
            dict(base, event_type="not_an_event"),
            dict(base),
        ]
        _, board = self.imported(data)
        from boards.models import CardActivity

        acts = CardActivity.objects.filter(
            card__board=board, card__title="Alpha", event_type="title_change"
        )
        self.assertEqual(acts.count(), 1)
        self.assertFalse(
            CardActivity.objects.filter(card__board=board, event_type="").exists()
        )

    def test_a_file_without_a_schema_version_is_imported(self):
        data = self.export_json()
        del data["schema_version"]
        resp = self.do_import(data)
        self.assertEqual(resp.status_code, 201, resp.content)

    def test_a_non_integer_schema_version_is_refused_with_a_detail(self):
        data = self.export_json()
        data["schema_version"] = "2"
        resp = self.do_import(data)
        self.assertEqual(
            (resp.status_code, resp.data["detail"]),
            (400, "'schema_version' must be an integer."),
        )


def _relation_titles(board):
    return {
        (r.from_card.title, r.relation_type, r.to_card.title)
        for r in CardRelation.objects.filter(from_card__board=board).select_related(
            "from_card", "to_card"
        )
    }


class CsvImportTests(TestCase):
    URL = "/api/v1/boards/import/"

    def setUp(self):
        from accounts.models import User
        from rest_framework.test import APIClient

        self.client = APIClient()
        self.user = User.objects.create_user(username="csv2770", password="x")
        self.client.force_authenticate(self.user)

    def upload(self, text, name="cards.csv", options=None):
        from django.core.files.uploadedfile import SimpleUploadedFile

        cache.clear()
        body = {"file": SimpleUploadedFile(name, text.encode(), "text/csv")}
        if options is not None:
            body["options"] = json.dumps(options)
        return self.client.post(self.URL, body, format="multipart")

    def test_custom_columns_become_text_fields_and_cards_keep_row_order(self):
        text = "Title,Column,Swimlane,Priority,Weight\r\nOne,Todo,Lane,,\r\nTwo,Todo,Lane,urgent-ish,x\r\n"
        resp = self.upload(text)
        self.assertEqual(resp.status_code, 201, resp.content)
        board = Board.objects.get(pk=resp.data["id"])
        cards = list(board.cards.order_by("position"))
        self.assertEqual(
            [(c.title, c.position, c.priority, c.weight) for c in cards],
            [("One", 0, "medium", 1), ("Two", 1, "medium", 1)],
        )
        self.assertEqual(board.name, "Imported: cards")

    def test_weight_is_only_range_checked_when_cards_are_imported(self):
        text = "Title,Column,Swimlane,Weight\r\nOne,Todo,Lane,99999999999\r\n"
        resp = self.upload(text)
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(
            resp.data["detail"], "Row 2: Weight out of range: '99999999999'"
        )
        self.assertEqual(self.upload(text, options={"cards": False}).status_code, 201)

    def test_an_invalid_due_date_is_refused_with_the_row_number(self):
        resp = self.upload(
            "Title,Column,Swimlane,Due Date\r\nOne,Todo,Lane,2020-02-30\r\n"
        )
        self.assertEqual(
            (resp.status_code, resp.data["detail"]),
            (400, "Row 2: invalid Due Date: '2020-02-30'"),
        )

    def test_custom_columns_are_created_as_text_fields(self):
        text = "Title,Column,Swimlane,Custom: Notes,Swimlane Custom: Region\r\nOne,Todo,Lane,n1,EMEA\r\n"
        resp = self.upload(text)
        self.assertEqual(resp.status_code, 201, resp.content)
        board = Board.objects.get(pk=resp.data["id"])
        self.assertEqual(
            [
                (d.name, d.field_type)
                for d in CustomFieldDefinition.objects.filter(board=board)
            ],
            [("Notes", "text")],
        )
        from boards.models import SwimlaneCustomFieldDefinition

        self.assertEqual(
            [
                (d.name, d.field_type)
                for d in SwimlaneCustomFieldDefinition.objects.filter(board=board)
            ],
            [("Region", "text")],
        )

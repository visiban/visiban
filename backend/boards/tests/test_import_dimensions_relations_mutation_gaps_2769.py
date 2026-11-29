"""Exact-value assertions for the dimension-plan, relation and deleted-card-block helpers (#2769).

The weekly mutation run left 96 survivors in ``boards/views/import_export.py``:
``_imported_dimension_plans``, ``_relation_pairs``, ``_relation_index``,
``_restorable_block``, ``_imported_deleted_card_blocks``, ``_relations_export``,
``_imported_plan_owner_names``, ``_imported_value_changed_at``,
``_imported_relations`` and the export's ``_dimension_plans_by_name``. The
feature suites assert outcomes ("the plan came through"); these pin the exact
value, the boundary and the skip-versus-stop behavior each mutant changes. The
helpers are pure, so most tests call them directly with a bad entry placed
*before* a good one, which is what tells ``continue`` from ``break``.
"""

import datetime
import json
from types import SimpleNamespace

from django.core.cache import cache
from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board,
    BoardMembership,
    Card,
    CardDimensionPlan,
    CardRelation,
    Column,
    CustomFieldDefinition,
    Swimlane,
)
from boards.views import import_export as ie

UTC = datetime.timezone.utc


class RelationIndexTests(SimpleTestCase):
    def test_accepts_the_first_and_last_index_only(self):
        self.assertEqual(ie._relation_index(0, 3), 0)
        self.assertEqual(ie._relation_index(2, 3), 2)
        self.assertIsNone(ie._relation_index(3, 3))
        self.assertIsNone(ie._relation_index(-1, 3))

    def test_rejects_bool_and_non_integers(self):
        self.assertIsNone(ie._relation_index(True, 3))
        self.assertIsNone(ie._relation_index(False, 3))
        self.assertIsNone(ie._relation_index(1.0, 3))
        self.assertIsNone(ie._relation_index("1", 3))
        self.assertIsNone(ie._relation_index(None, 3))

    def test_empty_card_list_has_no_valid_index(self):
        self.assertIsNone(ie._relation_index(0, 0))


class RelationPairsTests(SimpleTestCase):
    def test_bad_entries_are_skipped_not_fatal(self):
        good = {"from": 0, "kind": "blocks", "to": 1}
        entries = [
            "not a dict",
            5,
            None,
            {"from": 0, "to": 1},  # no kind
            {"from": 0, "kind": 5, "to": 1},
            {"from": 0, "kind": ["blocks"], "to": 1},
            {"from": 0, "kind": "duplicates", "to": 1},
            {"from": None, "kind": "blocks", "to": 1},
            {"from": 0, "kind": "blocks", "to": None},
            {"from": 9, "kind": "blocks", "to": 1},
            {"from": 0, "kind": "blocks", "to": 9},
            {"from": 1, "kind": "blocks", "to": 1},
            {"kind": "blocks", "to": 1},
            {"from": 0, "kind": "blocks"},
            good,
        ]
        self.assertEqual(ie._relation_pairs(entries, 3), [(0, "blocks", 1)])

    def test_each_skip_keeps_going(self):
        # One bad entry of each kind, then a good one: a skip that stopped the
        # loop would return [] here.
        for bad in (
            "x",
            {"from": 0, "kind": 5, "to": 1},
            {"from": 0, "kind": "nope", "to": 1},
            {"from": 7, "kind": "blocks", "to": 1},
            {"from": 0, "kind": "blocks", "to": 7},
            {"from": 1, "kind": "blocks", "to": 1},
        ):
            with self.subTest(bad=bad):
                pairs = ie._relation_pairs([bad, {"from": 0, "kind": "blocks", "to": 2}], 3)
                self.assertEqual(pairs, [(0, "blocks", 2)])

    def test_symmetric_pair_is_put_lower_index_first_directed_is_kept(self):
        self.assertEqual(
            ie._relation_pairs([{"from": 2, "kind": "relates_to", "to": 0}], 3),
            [(0, "relates_to", 2)],
        )
        self.assertEqual(
            ie._relation_pairs([{"from": 0, "kind": "relates_to", "to": 2}], 3),
            [(0, "relates_to", 2)],
        )
        self.assertEqual(
            ie._relation_pairs([{"from": 2, "kind": "blocks", "to": 0}], 3),
            [(2, "blocks", 0)],
        )

    def test_duplicates_and_the_blocks_two_cycle_are_dropped(self):
        entries = [
            {"from": 0, "kind": "blocks", "to": 1},
            {"from": 0, "kind": "blocks", "to": 1},  # duplicate
            {"from": 1, "kind": "blocks", "to": 0},  # reverse of an earlier blocks
            {"from": 1, "kind": "relates_to", "to": 0},
            {"from": 0, "kind": "relates_to", "to": 1},  # reverse of relates_to
            {"from": 1, "kind": "blocks", "to": 2},
        ]
        self.assertEqual(
            ie._relation_pairs(entries, 3),
            [(0, "blocks", 1), (0, "relates_to", 1), (1, "blocks", 2)],
        )

    def test_duplicate_skip_keeps_going(self):
        entries = [
            {"from": 0, "kind": "blocks", "to": 1},
            {"from": 1, "kind": "blocks", "to": 0},
            {"from": 0, "kind": "blocks", "to": 2},
        ]
        self.assertEqual(ie._relation_pairs(entries, 3), [(0, "blocks", 1), (0, "blocks", 2)])

    def test_same_pair_with_different_kinds_is_not_a_duplicate(self):
        entries = [
            {"from": 0, "kind": "blocks", "to": 1},
            {"from": 0, "kind": "relates_to", "to": 1},
        ]
        self.assertEqual(ie._relation_pairs(entries, 2), [(0, "blocks", 1), (0, "relates_to", 1)])

    def test_seen_is_per_call(self):
        entry = [{"from": 0, "kind": "blocks", "to": 1}]
        self.assertEqual(ie._relation_pairs(entry, 2), [(0, "blocks", 1)])
        self.assertEqual(ie._relation_pairs(entry, 2), [(0, "blocks", 1)])

    def test_empty_input(self):
        self.assertEqual(ie._relation_pairs([], 3), [])


class RestorableBlockTests(SimpleTestCase):
    T1 = "2026-03-01T09:00:00Z"
    T2 = "2026-03-01T10:00:00Z"

    def test_needs_a_usable_blocked_at(self):
        for entry in ({}, {"blocked_at": None}, {"blocked_at": "garbage"}, {"blocked_at": 5}):
            with self.subTest(entry=entry):
                self.assertIs(ie._restorable_block(entry, keep_open=True), False)

    def test_open_entry_follows_keep_open(self):
        entry = {"blocked_at": self.T1}
        self.assertIs(ie._restorable_block(entry, keep_open=True), True)
        self.assertIs(ie._restorable_block(entry, keep_open=False), False)

    def test_unusable_unblocked_at_counts_as_open(self):
        entry = {"blocked_at": self.T1, "unblocked_at": "garbage"}
        self.assertIs(ie._restorable_block(entry, keep_open=True), True)
        self.assertIs(ie._restorable_block(entry, keep_open=False), False)

    def test_must_not_end_before_it_starts(self):
        for keep_open in (True, False):
            with self.subTest(keep_open=keep_open):
                self.assertIs(
                    ie._restorable_block(
                        {"blocked_at": self.T2, "unblocked_at": self.T1}, keep_open=keep_open
                    ),
                    False,
                )
                self.assertIs(
                    ie._restorable_block(
                        {"blocked_at": self.T1, "unblocked_at": self.T2}, keep_open=keep_open
                    ),
                    True,
                )
                self.assertIs(
                    ie._restorable_block(
                        {"blocked_at": self.T1, "unblocked_at": self.T1}, keep_open=keep_open
                    ),
                    True,
                )


class ImportedValueChangedAtTests(SimpleTestCase):
    NOW = datetime.datetime(2026, 3, 1, 12, 0, tzinfo=UTC)

    def test_past_time_is_kept_exactly(self):
        self.assertEqual(
            ie._imported_value_changed_at("2026-03-01T11:59:59Z", self.NOW),
            datetime.datetime(2026, 3, 1, 11, 59, 59, tzinfo=UTC),
        )

    def test_now_is_kept_and_future_is_dropped(self):
        self.assertEqual(ie._imported_value_changed_at("2026-03-01T12:00:00Z", self.NOW), self.NOW)
        self.assertIsNone(ie._imported_value_changed_at("2026-03-01T12:00:01Z", self.NOW))

    def test_missing_or_malformed_is_none(self):
        self.assertIsNone(ie._imported_value_changed_at(None, self.NOW))
        self.assertIsNone(ie._imported_value_changed_at("garbage", self.NOW))


class PlanOwnerNamesTests(SimpleTestCase):
    def test_collects_exactly_the_string_owners(self):
        cards = [
            "not a card",
            {},
            {"dimension_plans": None},
            {"dimension_plans": ["list"]},
            {"dimension_plans": {"A": "not a plan", "B": {"owner": 5}, "C": {"owner": ""}, "D": {}}},
            {"dimension_plans": {"A": {"owner": "ann"}, "B": {"owner": "bob"}}},
            {"dimension_plans": {"A": {"owner": "cy"}}},
        ]
        self.assertEqual(list(ie._imported_plan_owner_names(cards)), ["ann", "bob", "cy"])


class ImportedDimensionPlansTests(SimpleTestCase):
    def setUp(self):
        self.dim = SimpleNamespace(name="Security", is_dimension=True)
        self.other = SimpleNamespace(name="Legal", is_dimension=True)
        self.plain = SimpleNamespace(name="Notes", is_dimension=False)
        self.defs = {"Security": self.dim, "Legal": self.other, "Notes": self.plain}
        self.ann = object()
        self.users = {"ann": self.ann}

    def plans(self, raw):
        return ie._imported_dimension_plans(raw, self.defs, self.users)

    def test_not_a_mapping_is_empty(self):
        for raw in (None, [], "x", 5):
            self.assertEqual(self.plans(raw), [])

    def test_full_plan_is_returned_exactly(self):
        raw = {"Security": {"owner": "Ann", "next_action": "  Review  ", "target_date": "2026-01-25"}}
        self.assertEqual(
            self.plans(raw), [(self.dim, self.ann, "Review", datetime.date(2026, 1, 25))]
        )

    def test_skipped_entries_do_not_stop_the_loop(self):
        good = {"Legal": {"next_action": "ok"}}
        for bad in (
            {5: {"next_action": "x"}},
            {"Unknown": {"next_action": "x"}},
            {"Notes": {"next_action": "x"}},
            {"Security": "not a plan"},
            {"Security": {"next_action": 5}},
            {"Security": {"next_action": "a\x00b"}},
            {"Security": {"next_action": "x" * 201}},
            {"Security": {}},
        ):
            with self.subTest(bad=bad):
                raw = {**bad, **good}
                self.assertEqual(self.plans(raw), [(self.other, None, "ok", None)])

    def test_next_action_defaults_strips_and_has_a_length_limit(self):
        self.assertEqual(
            self.plans({"Security": {"owner": "ann", "next_action": None}}),
            [(self.dim, self.ann, "", None)],
        )
        self.assertEqual(
            self.plans({"Security": {"owner": "ann", "next_action": "   "}}),
            [(self.dim, self.ann, "", None)],
        )
        self.assertEqual(
            self.plans({"Security": {"next_action": "y" * 200}}),
            [(self.dim, None, "y" * 200, None)],
        )
        self.assertEqual(self.plans({"Security": {"next_action": "y" * 201}}), [])
        # Falsy non-strings take the default rather than being rejected.
        self.assertEqual(
            self.plans({"Security": {"owner": "ann", "next_action": 0}}),
            [(self.dim, self.ann, "", None)],
        )

    def test_owner_resolution(self):
        def owner_of(owner):
            out = self.plans({"Security": {"owner": owner, "next_action": "go"}})
            return out[0][1]

        self.assertIs(owner_of("ann"), self.ann)
        self.assertIs(owner_of("ANN"), self.ann)
        self.assertIsNone(owner_of("nobody"))
        self.assertIsNone(owner_of(""))
        self.assertIsNone(owner_of(7))
        self.assertIsNone(owner_of(None))

    def test_target_date_parsing(self):
        def target_of(target):
            return self.plans({"Security": {"next_action": "go", "target_date": target}})[0][3]

        self.assertEqual(target_of("2026-02-03"), datetime.date(2026, 2, 3))
        self.assertIsNone(target_of("2026-13-45"))  # parse_date raises ValueError
        self.assertIsNone(target_of("garbage"))
        self.assertIsNone(target_of(20260203))
        self.assertIsNone(target_of(None))

    def test_a_plan_with_nothing_set_is_dropped_but_any_one_part_keeps_it(self):
        self.assertEqual(self.plans({"Security": {}}), [])
        self.assertEqual(
            self.plans({"Security": {"owner": "nobody", "next_action": "", "target_date": "x"}}), []
        )
        self.assertEqual(self.plans({"Security": {"owner": "ann"}}), [(self.dim, self.ann, "", None)])
        self.assertEqual(self.plans({"Security": {"next_action": "a"}}), [(self.dim, None, "a", None)])
        self.assertEqual(
            self.plans({"Security": {"target_date": "2026-02-03"}}),
            [(self.dim, None, "", datetime.date(2026, 2, 3))],
        )

    def test_order_follows_the_file(self):
        raw = {"Legal": {"next_action": "1"}, "Security": {"next_action": "2"}}
        self.assertEqual([p[2] for p in self.plans(raw)], ["1", "2"])


class ImportedRelationsTests(TestCase):
    def test_rows_follow_the_pairs_and_default_to_none(self):
        user = User.objects.create_user(username="rel2769", password="pw-2769-x")
        cards = [Card(title="a"), Card(title="b"), Card(title="c")]
        data = {"relations": [{"from": 2, "kind": "blocks", "to": 0}]}
        rows = ie._imported_relations(data, cards, user)
        self.assertEqual(len(rows), 1)
        self.assertIs(rows[0].from_card, cards[2])
        self.assertIs(rows[0].to_card, cards[0])
        self.assertEqual(rows[0].relation_type, "blocks")
        self.assertEqual(rows[0].created_by, user)
        self.assertEqual(ie._imported_relations({}, cards, user), [])


class DeletedCardBlocksTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="blk2769", password="pw-2769-x")
        self.board = Board.objects.create(name="B2769", owner=self.user)
        self.identity = {
            "card_id": None,
            "board_id": self.board.pk,
            "card_uid": "uid-2769",
            "card_title": "Gone",
        }

    def blocks(self, entry):
        return ie._imported_deleted_card_blocks(entry, self.identity, {}, self.user)

    def test_row_values_are_exact(self):
        rows = self.blocks(
            {
                "blocks": [
                    {
                        "blocked_at": "2026-03-01T09:00:00Z",
                        "unblocked_at": "2026-03-01T10:30:00Z",
                        "reason": "  Waiting  ",
                        "resolution": "  Shipped  ",
                        "blocked_by": "ann",
                    }
                ]
            }
        )
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual(row.blocked_at, datetime.datetime(2026, 3, 1, 9, 0, tzinfo=UTC))
        self.assertEqual(row.unblocked_at, datetime.datetime(2026, 3, 1, 10, 30, tzinfo=UTC))
        self.assertEqual(row.reason, "Waiting")
        self.assertEqual(row.resolution, "Shipped")
        self.assertEqual(row.imported_from_username, "ann")
        self.assertEqual(row.blocked_by, self.user)
        self.assertEqual(row.unblocked_by, self.user)
        self.assertIsNone(row.card_id)
        self.assertEqual(row.card_uid, "uid-2769")

    def test_original_name_of_a_round_trip_wins(self):
        rows = self.blocks(
            {
                "blocks": [
                    {
                        "blocked_at": "2026-03-01T09:00:00Z",
                        "reason": "r",
                        "blocked_by": "second-importer",
                        "imported_from_username": "first-source",
                    }
                ]
            }
        )
        self.assertEqual(rows[0].imported_from_username, "first-source")

    def test_open_entry_is_kept_with_blank_resolution(self):
        for resolution in (None, "", {}):
            entry = {"blocked_at": "2026-03-01T09:00:00Z", "reason": "r"}
            if resolution != {}:
                entry["resolution"] = resolution
            with self.subTest(resolution=resolution):
                rows = self.blocks({"blocks": [entry]})
                self.assertEqual(len(rows), 1)
                self.assertIsNone(rows[0].unblocked_at)
                self.assertIsNone(rows[0].unblocked_by)
                self.assertEqual(rows[0].resolution, "")
                self.assertEqual(rows[0].imported_from_username, "")

    def test_unrestorable_entries_are_filtered_and_the_rest_kept(self):
        rows = self.blocks(
            {
                "blocks": [
                    {"reason": "no blocked_at"},
                    {
                        "blocked_at": "2026-03-01T10:00:00Z",
                        "unblocked_at": "2026-03-01T09:00:00Z",
                        "reason": "ends before it starts",
                    },
                    {"blocked_at": "2026-03-01T09:00:00Z", "reason": "kept"},
                ]
            }
        )
        self.assertEqual([r.reason for r in rows], ["kept"])

    def test_entry_without_blocks_is_empty(self):
        self.assertEqual(self.blocks({}), [])


class ExportShapeTests(TestCase):
    def setUp(self):
        cache.clear()
        self.owner = User.objects.create_user(username="own2769", password="pw-2769-x")
        self.board = Board.objects.create(name="Export 2769", owner=self.owner)
        BoardMembership.objects.create(board=self.board, user=self.owner, role="admin")
        self.col = Column.objects.create(board=self.board, name="Todo", position=0)
        self.lane = Swimlane.objects.create(board=self.board, name="Lane", position=0)
        self.cards = [
            Card.objects.create(
                board=self.board, column=self.col, swimlane=self.lane, title=t,
                created_by=self.owner, position=i,
            )
            for i, t in enumerate(("A", "B", "C"))
        ]

    def test_relations_export_uses_exact_keys_and_skips_ends_outside_the_index(self):
        a, b, c = self.cards
        CardRelation.objects.create(from_card=a, to_card=b, relation_type="blocks", created_by=self.owner)
        CardRelation.objects.create(from_card=b, to_card=c, relation_type="blocks", created_by=self.owner)
        CardRelation.objects.create(from_card=c, to_card=a, relation_type="blocks", created_by=self.owner)
        CardRelation.objects.create(from_card=a, to_card=c, relation_type="relates_to", created_by=self.owner)
        out = ie._relations_export(self.board, {a.pk: 0, b.pk: 1, c.pk: 2})
        self.assertEqual(
            out,
            [
                {"from": 0, "kind": "blocks", "to": 1},
                {"from": 1, "kind": "blocks", "to": 2},
                {"from": 2, "kind": "blocks", "to": 0},
                {"from": 0, "kind": "relates_to", "to": 2},
            ],
        )
        # Only one end in the export: dropped, whichever end it is.
        self.assertEqual(
            ie._relations_export(self.board, {a.pk: 0, b.pk: 1}),
            [{"from": 0, "kind": "blocks", "to": 1}],
        )
        self.assertEqual(ie._relations_export(self.board, {c.pk: 0}), [])

    def test_exported_dimension_plans_are_keyed_by_name_with_exact_fields(self):
        sec = CustomFieldDefinition.objects.create(
            board=self.board, name="Security", field_type="dropdown",
            choices_json=["Pending", "Approved"], is_dimension=True, position=0,
        )
        legal = CustomFieldDefinition.objects.create(
            board=self.board, name="Legal", field_type="dropdown",
            choices_json=["Pending", "Approved"], is_dimension=True, position=1,
        )
        card = self.cards[0]
        CardDimensionPlan.objects.create(
            card=card, field_definition=sec, owner=self.owner,
            next_action="Review the threat model", target_date=datetime.date(2026, 1, 25),
        )
        CardDimensionPlan.objects.create(
            card=card, field_definition=legal, owner=None, next_action="", target_date=None,
        )
        client = APIClient()
        client.force_authenticate(self.owner)
        resp = client.get(f"/api/v1/boards/{self.board.pk}/export/", {"format": "json"})
        self.assertEqual(resp.status_code, 200)
        body = json.loads(b"".join(resp.streaming_content) if resp.streaming else resp.content)
        exported = {c["title"]: c for c in body["cards"]}["A"]
        self.assertEqual(
            exported["dimension_plans"],
            {
                "Security": {
                    "owner": "own2769",
                    "next_action": "Review the threat model",
                    "target_date": "2026-01-25",
                },
                "Legal": {"owner": None, "next_action": "", "target_date": None},
            },
        )


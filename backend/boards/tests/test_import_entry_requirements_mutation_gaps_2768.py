"""Mutation gap tests for the field-set and entry-requirement import helpers (#2768).

``backend-mutation-report`` found 176 surviving mutants in the 1.3 import
helpers of ``boards/views/import_export.py`` (``_validate_import_field_sets``,
``_entry_requirements_error``, ``_import_entry_requirements`` and neighbors).
The feature suites assert outcomes (a 400, a row created); these tests call the
helpers directly and assert the exact message, boundary or return value.
"""

from django.test import SimpleTestCase, TestCase

from accounts.models import User
from boards.models import (
    Board,
    Column,
    ColumnEntryRequirement,
    CustomFieldDefinition,
    CustomFieldSet,
    SwimlaneCustomFieldDefinition,
)
from boards.serializers import (
    CustomFieldDefinitionSerializer,
    SwimlaneCustomFieldDefinitionSerializer,
)
from boards.views import import_export as ie

FIELDS = {"Amount", "Champion", "Other"}
LANES = {"Enterprise", "SMB"}


def _fs(raw, fields=FIELDS, lanes=LANES):
    return ie._validate_import_field_sets(raw, fields, lanes)


def _err(raw):
    entries, err = _fs(raw)
    assert entries is None, entries
    return err


class FieldSetListTests(SimpleTestCase):
    def test_none_is_an_empty_list(self):
        self.assertEqual(_fs(None), ([], None))

    def test_non_list(self):
        self.assertEqual(_fs({"name": "x"}), (None, "'field_sets' must be a list."))

    def test_cap_boundary(self):
        ok = [{"name": f"s{i}"} for i in range(CustomFieldSet.SET_CAP)]
        entries, err = _fs(ok)
        self.assertIsNone(err)
        self.assertEqual(len(entries), CustomFieldSet.SET_CAP)
        self.assertEqual(
            _fs(ok + [{"name": "extra"}]),
            (None, "'field_sets' has 11 entries; a board may define at most 10."),
        )

    def test_entry_must_be_object_names_its_index(self):
        self.assertEqual(
            _err([{"name": "a"}, "x"]),
            "'field_sets' entry at index 1 must be an object.",
        )


class FieldSetNameTests(SimpleTestCase):
    MSG = "'field_sets' entry at index 0: 'name' must be a non-empty string of at most 100 characters."

    def test_bad_names(self):
        for name in (None, 5, "", "   ", "a" * 101, " " + "a" * 101, "a\x00b"):
            with self.subTest(name=name):
                self.assertEqual(_err([{"name": name}]), self.MSG)

    def test_missing_name(self):
        self.assertEqual(_err([{}]), self.MSG)

    def test_length_is_measured_after_strip(self):
        entries, err = _fs([{"name": " " + "a" * 100 + " "}])
        self.assertIsNone(err)
        self.assertEqual(entries[0]["name"], "a" * 100)

    def test_duplicate_after_strip(self):
        self.assertEqual(
            _err([{"name": "A"}, {"name": " A "}]),
            "'field_sets' entry at index 1: duplicate field set name 'A'.",
        )

    def test_distinct_names_pass(self):
        entries, err = _fs([{"name": "A"}, {"name": "B"}])
        self.assertIsNone(err)
        self.assertEqual([e["name"] for e in entries], ["A", "B"])


class FieldSetDescriptionTests(SimpleTestCase):
    def test_bad_descriptions(self):
        msg = "'field_sets' entry at index 0: 'description' must be a string of at most 120 characters."
        for desc in (5, ["x"], "d" * 121, "a\x00b"):
            with self.subTest(desc=desc):
                self.assertEqual(_err([{"name": "A", "description": desc}]), msg)

    def test_description_boundary_and_normalization(self):
        entries, _ = _fs([{"name": "A", "description": "d" * 120}])
        self.assertEqual(entries[0]["description"], "d" * 120)
        for desc, want in ((None, None), ("", None), ("   ", None), ("  hi  ", "hi")):
            with self.subTest(desc=desc):
                entries, err = _fs([{"name": "A", "description": desc}])
                self.assertIsNone(err)
                self.assertEqual(entries[0]["description"], want)

    def test_missing_description_is_none(self):
        self.assertIsNone(_fs([{"name": "A"}])[0][0]["description"])


class FieldSetSizeScopeTests(SimpleTestCase):
    def test_defaults(self):
        entries, _ = _fs([{"name": "A"}])
        self.assertEqual(
            entries[0],
            {
                "name": "A",
                "description": None,
                "default_size": "summary",
                "scope": "all",
                "fields": [],
                "swimlanes": [],
            },
        )

    def test_bad_size_and_scope(self):
        for size in ("huge", 5, None, ["summary"]):
            with self.subTest(size=size):
                self.assertEqual(
                    _err([{"name": "A", "default_size": size}]),
                    f"'field_sets' entry at index 0: unknown 'default_size' {ie._bounded_repr(size)}.",
                )
        for scope in ("nope", 5, None):
            with self.subTest(scope=scope):
                self.assertEqual(
                    _err([{"name": "A", "scope": scope}]),
                    f"'field_sets' entry at index 0: unknown 'scope' {ie._bounded_repr(scope)}.",
                )

    def test_every_size_and_scope_is_accepted(self):
        for size in ("collapsed", "summary", "expanded"):
            for scope in ("all", "swimlanes"):
                entries, err = _fs(
                    [{"name": "A", "default_size": size, "scope": scope}]
                )
                self.assertIsNone(err)
                self.assertEqual(
                    (entries[0]["default_size"], entries[0]["scope"]), (size, scope)
                )


class FieldSetMembersTests(SimpleTestCase):
    def test_fields_and_swimlanes_must_be_lists(self):
        msg = "'field_sets' entry at index 0: 'fields' and 'swimlanes' must be lists."
        self.assertEqual(_err([{"name": "A", "fields": "Amount"}]), msg)
        self.assertEqual(_err([{"name": "A", "swimlanes": "Enterprise"}]), msg)
        self.assertEqual(
            _err([{"name": "A", "fields": {"a": 1}, "swimlanes": []}]), msg
        )

    def test_null_lists_are_empty(self):
        entries, err = _fs([{"name": "A", "fields": None, "swimlanes": None}])
        self.assertIsNone(err)
        self.assertEqual((entries[0]["fields"], entries[0]["swimlanes"]), ([], []))

    def test_unknown_or_non_string_field(self):
        prefix = "'field_sets' entry at index 0: 'fields' references a field not in 'custom_fields': "
        self.assertEqual(_err([{"name": "A", "fields": ["Nope"]}]), prefix + "'Nope'")
        self.assertEqual(_err([{"name": "A", "fields": [5]}]), prefix + "5")
        self.assertEqual(
            _err([{"name": "A", "fields": ["Amount", "Nope"]}]), prefix + "'Nope'"
        )

    def test_field_in_two_sets_or_twice(self):
        msg = "'field_sets' entry at index 1: field 'Amount' is already in another set."
        self.assertEqual(
            _err(
                [
                    {"name": "A", "fields": ["Amount"]},
                    {"name": "B", "fields": ["Amount"]},
                ]
            ),
            msg,
        )
        self.assertEqual(
            _err([{"name": "A"}, {"name": "B", "fields": ["Amount", "Amount"]}]), msg
        )

    def test_distinct_fields_in_two_sets(self):
        entries, err = _fs(
            [
                {"name": "A", "fields": ["Amount"]},
                {"name": "B", "fields": ["Champion", "Other"]},
            ]
        )
        self.assertIsNone(err)
        self.assertEqual(
            [e["fields"] for e in entries], [["Amount"], ["Champion", "Other"]]
        )

    def test_undefined_or_non_string_lane(self):
        prefix = "'field_sets' entry at index 0: 'swimlanes' references an undefined swimlane: "
        self.assertEqual(
            _err([{"name": "A", "swimlanes": ["Nope"]}]), prefix + "'Nope'"
        )
        self.assertEqual(_err([{"name": "A", "swimlanes": [7]}]), prefix + "7")
        self.assertEqual(
            _err([{"name": "A", "swimlanes": ["SMB", "Nope"]}]), prefix + "'Nope'"
        )

    def test_lanes_are_kept_only_for_a_lane_scoped_set(self):
        scoped, _ = _fs(
            [{"name": "A", "scope": "swimlanes", "swimlanes": ["SMB", "Enterprise"]}]
        )
        self.assertEqual(scoped[0]["swimlanes"], ["SMB", "Enterprise"])
        everywhere, _ = _fs([{"name": "A", "scope": "all", "swimlanes": ["SMB"]}])
        self.assertEqual(everywhere[0]["swimlanes"], [])
        empty, _ = _fs([{"name": "A", "scope": "swimlanes"}])
        self.assertEqual(empty[0]["swimlanes"], [])

    def test_full_entry_shape(self):
        entries, err = _fs(
            [
                {
                    "name": " A ",
                    "description": " d ",
                    "default_size": "expanded",
                    "scope": "swimlanes",
                    "fields": ["Amount"],
                    "swimlanes": ["SMB"],
                }
            ]
        )
        self.assertIsNone(err)
        self.assertEqual(
            entries,
            [
                {
                    "name": "A",
                    "description": "d",
                    "default_size": "expanded",
                    "scope": "swimlanes",
                    "fields": ["Amount"],
                    "swimlanes": ["SMB"],
                }
            ],
        )


def _defs(n, **extra):
    return [{"name": f"f{i}", "field_type": "text", **extra} for i in range(n)]


class FieldDefinitionPinPoolTests(SimpleTestCase):
    def _run(self, raw, swimlane=False):
        if swimlane:
            return ie._validate_import_field_definitions(
                raw,
                SwimlaneCustomFieldDefinitionSerializer,
                SwimlaneCustomFieldDefinition,
                "show_on_row",
                "swimlane_custom_fields",
            )
        return ie._validate_import_field_definitions(
            raw,
            CustomFieldDefinitionSerializer,
            CustomFieldDefinition,
            "show_on_card",
            "custom_fields",
        )

    def _dim(self, n, pinned=True):
        return [
            {
                "name": f"d{i}",
                "field_type": "dropdown",
                "choices": ["a", "b"],
                "is_dimension": True,
                "show_on_card": pinned,
            }
            for i in range(n)
        ]

    def test_generic_pins_over_cap(self):
        raw = _defs(3, show_on_card=True)
        self.assertEqual(
            self._run(raw),
            (
                None,
                "'custom_fields' pins 3 fields with 'show_on_card'; at most 2 are allowed.",
            ),
        )

    def test_generic_pins_at_cap_pass(self):
        validated, err = self._run(_defs(2, show_on_card=True))
        self.assertIsNone(err)
        self.assertEqual(len(validated), 2)

    def test_dimension_pins_over_cap(self):
        self.assertEqual(
            self._run(self._dim(4)),
            (
                None,
                "'custom_fields' pins 4 dimensions with 'show_on_card'; at most 3 are allowed.",
            ),
        )

    def test_pools_are_counted_separately(self):
        raw = _defs(2, show_on_card=True) + self._dim(3)
        validated, err = self._run(raw)
        self.assertIsNone(err)
        self.assertEqual(len(validated), 5)

    def test_unpinned_dimensions_do_not_count(self):
        validated, err = self._run(self._dim(5, pinned=False))
        self.assertIsNone(err)
        self.assertEqual(len(validated), 5)

    def test_dimensions_over_cap_with_few_generic_pins(self):
        raw = _defs(1, show_on_card=True) + self._dim(4)
        self.assertEqual(
            self._run(raw)[1],
            "'custom_fields' pins 4 dimensions with 'show_on_card'; at most 3 are allowed.",
        )

    def test_swimlane_model_has_one_pool(self):
        cap = SwimlaneCustomFieldDefinition.MAX_PINNED_PER_BOARD
        ok = [
            {"name": f"r{i}", "field_type": "text", "show_on_row": True}
            for i in range(cap)
        ]
        self.assertIsNone(self._run(ok, swimlane=True)[1])
        over = ok + [{"name": "extra", "field_type": "text", "show_on_row": True}]
        self.assertEqual(
            self._run(over, swimlane=True),
            (
                None,
                f"'swimlane_custom_fields' pins {cap + 1} fields with 'show_on_row'; "
                f"at most {cap} are allowed.",
            ),
        )


class EnforcementErrorTests(SimpleTestCase):
    def test_valid_values(self):
        for v in (None, "warn", "block", "hard"):
            self.assertIsNone(ie._entry_enforcement_error(v))

    def test_invalid_values_have_the_exact_message(self):
        for v in ("soft", "", 5, ["warn"], True):
            self.assertEqual(
                ie._entry_enforcement_error(v),
                'must be null, "warn", "block" or "hard"',
            )


def _req(**kw):
    return {"field": "Amount", "operator": "filled", **kw}


class EntryRequirementsErrorTests(SimpleTestCase):
    e = staticmethod(ie._entry_requirements_error)

    def test_none_and_empty(self):
        self.assertIsNone(self.e(None))
        self.assertIsNone(self.e([]))

    def test_list_cap(self):
        cap = ColumnEntryRequirement.MAX_PER_COLUMN
        self.assertIsNone(self.e([_req() for _ in range(cap)]))
        msg = f"must be a list of at most {cap} requirements"
        self.assertEqual(self.e([_req() for _ in range(cap + 1)]), msg)
        self.assertEqual(self.e({"field": "x"}), msg)
        self.assertEqual(self.e("x"), msg)

    def test_entry_must_be_an_object(self):
        self.assertEqual(self.e([_req(), 5]), "entry 1 must be an object")

    def test_operator_must_be_known(self):
        for op in ("bogus", 5, None, ""):
            with self.subTest(op=op):
                self.assertEqual(
                    self.e([{"field": "A", "operator": op}]),
                    f"entry 0: unknown 'operator' {ie._bounded_repr(op)}",
                )
        self.assertEqual(
            self.e([_req(), {"field": "A"}]), "entry 1: unknown 'operator' None"
        )

    def test_every_operator_is_known(self):
        for op in ColumnEntryRequirement.Operator.values:
            if op == "set_complete":
                req = {"field_set": "S", "operator": op}
            elif op in {str(o) for o in ColumnEntryRequirement.OPERAND_OPERATORS}:
                req = {"field": "A", "operator": op, "operand": 1}
            else:
                req = {"field": "A", "operator": op}
            self.assertIsNone(self.e([req]), op)

    def test_blank_names(self):
        for key in ("field", "field_set"):
            for bad in ("", "   ", 5, ["x"]):
                with self.subTest(key=key, bad=bad):
                    req = {
                        "operator": "filled",
                        "field": "A",
                        "field_set": None,
                        key: bad,
                    }
                    self.assertEqual(
                        self.e([req]),
                        f"entry 0: '{key}' must be a non-empty name or null",
                    )

    def test_set_complete_targets(self):
        msg = "entry 0: 'set_complete' names a 'field_set' and no 'field'"
        self.assertIsNone(self.e([{"operator": "set_complete", "field_set": "S"}]))
        self.assertEqual(self.e([{"operator": "set_complete"}]), msg)
        self.assertEqual(self.e([{"operator": "set_complete", "field": "A"}]), msg)
        self.assertEqual(
            self.e([{"operator": "set_complete", "field": "A", "field_set": "S"}]), msg
        )

    def test_other_operators_target_a_field(self):
        msg = "entry 0: 'filled' names a 'field' and no 'field_set'"
        self.assertIsNone(self.e([{"operator": "filled", "field": "A"}]))
        self.assertEqual(self.e([{"operator": "filled"}]), msg)
        self.assertEqual(self.e([{"operator": "filled", "field_set": "S"}]), msg)
        self.assertEqual(
            self.e([{"operator": "filled", "field": "A", "field_set": "S"}]), msg
        )
        self.assertEqual(
            self.e([{"operator": "satisfied", "field_set": "S"}]),
            "entry 0: 'satisfied' names a 'field' and no 'field_set'",
        )

    def test_operand_must_be_a_number(self):
        msg = "entry 0: 'operand' must be a number"
        for op in ("gt", "gte", "lt", "lte", "min_count"):
            for bad in (
                "abc",
                None,
                True,
                False,
                "NaN",
                "Infinity",
                "-Infinity",
                10**14,
                -(10**14),
                "1e14",
            ):
                with self.subTest(op=op, bad=bad):
                    self.assertEqual(
                        self.e([{"field": "A", "operator": op, "operand": bad}]), msg
                    )
            self.assertEqual(self.e([{"field": "A", "operator": op}]), msg)

    def test_operand_boundaries_and_types(self):
        for good in (
            5,
            0,
            -3,
            1.5,
            "7",
            " 7 ",
            10**14 - 1,
            -(10**14 - 1),
            "99999999999999.5",
        ):
            with self.subTest(good=good):
                self.assertIsNone(
                    self.e([{"field": "A", "operator": "gte", "operand": good}])
                )

    def test_operand_rejected_where_unused(self):
        for op, targets in (
            ("filled", {"field": "A"}),
            ("satisfied", {"field": "A"}),
            ("set_complete", {"field_set": "S"}),
        ):
            for operand in (5, 0, "", "x", False):
                with self.subTest(op=op, operand=operand):
                    self.assertEqual(
                        self.e([{"operator": op, "operand": operand, **targets}]),
                        f"entry 0: '{op}' takes no 'operand'",
                    )
            self.assertIsNone(self.e([{"operator": op, "operand": None, **targets}]))

    def test_error_names_the_failing_entry_index(self):
        self.assertEqual(
            self.e([_req(), _req(), {"operator": "filled"}]),
            "entry 2: 'filled' names a 'field' and no 'field_set'",
        )


class ImportEntryRequirementsTests(TestCase):
    def setUp(self):
        owner = User.objects.create_user(username="ier_owner", password="pass")
        self.board = Board.objects.create(name="B", owner=owner)
        self.col_a = Column.objects.create(board=self.board, name="A", position=0)
        self.col_b = Column.objects.create(board=self.board, name="B", position=1)
        mk = CustomFieldDefinition.objects.create
        self.amount = mk(
            board=self.board, name="Amount", field_type="number", position=0
        )
        self.text = mk(board=self.board, name="Text", field_type="text", position=1)
        self.tags = mk(
            board=self.board, name="Tags", field_type="multi_select", position=2
        )
        self.dim = mk(
            board=self.board,
            name="Dim",
            field_type="dropdown",
            position=3,
            is_dimension=True,
        )
        self.fset = CustomFieldSet.objects.create(
            board=self.board, name="Set", position=0
        )
        self.cmap = {"A": self.col_a, "B": self.col_b}
        self.fmap = {
            "Amount": self.amount,
            "Text": self.text,
            "Tags": self.tags,
            "Dim": self.dim,
        }
        self.smap = {"Set": self.fset}

    def _run(self, cols):
        return ie._import_entry_requirements(cols, self.cmap, self.fmap, self.smap)

    def _rows(self, column):
        return list(
            ColumnEntryRequirement.objects.filter(column=column).order_by("position")
        )

    def test_rows_positions_and_enforcement(self):
        warnings = self._run(
            [
                {
                    "name": "A",
                    "entry_enforcement": "block",
                    "entry_requirements": [
                        {"field": "Amount", "operator": "gte", "operand": "5.5"},
                        {"field_set": "Set", "operator": "set_complete"},
                        {"field": "Tags", "operator": "min_count", "operand": 2},
                        {"field": "Dim", "operator": "satisfied"},
                    ],
                },
                {"name": "B"},
            ]
        )
        self.assertEqual(warnings, [])
        rows = self._rows(self.col_a)
        self.assertEqual([r.position for r in rows], [0, 1, 2, 3])
        self.assertEqual(
            [r.operator for r in rows],
            ["gte", "set_complete", "min_count", "satisfied"],
        )
        self.assertEqual(str(rows[0].operand), "5.500000")
        self.assertEqual(rows[0].field_definition, self.amount)
        self.assertIsNone(rows[0].field_set)
        self.assertEqual(rows[1].field_set, self.fset)
        self.assertIsNone(rows[1].field_definition)
        self.assertIsNone(rows[1].operand)
        self.assertEqual(str(rows[2].operand), "2.000000")
        self.assertIsNone(rows[3].operand)
        self.col_a.refresh_from_db()
        self.assertEqual(self.col_a.entry_enforcement, "block")
        self.assertEqual(self._rows(self.col_b), [])

    def test_unknown_field_is_skipped_with_a_warning(self):
        warnings = self._run(
            [
                {
                    "name": "A",
                    "entry_requirements": [{"field": "Nope", "operator": "filled"}],
                }
            ]
        )
        self.assertEqual(
            warnings,
            [
                "Skipped an entry requirement on column 'A': 'Nope' is not a field or field set in this file."
            ],
        )
        self.assertEqual(self._rows(self.col_a), [])

    def test_unknown_field_set_is_skipped_with_a_warning(self):
        warnings = self._run(
            [
                {
                    "name": "B",
                    "entry_requirements": [
                        {"field_set": "Ghost", "operator": "set_complete"}
                    ],
                }
            ]
        )
        self.assertEqual(
            warnings,
            [
                "Skipped an entry requirement on column 'B': 'Ghost' is not a field or field set in this file."
            ],
        )

    def test_known_field_wins_over_unknown_field_set_and_vice_versa(self):
        warnings = self._run(
            [
                {
                    "name": "A",
                    "entry_requirements": [
                        {"field": "Text", "field_set": "Ghost", "operator": "filled"},
                        {
                            "field": "Ghost",
                            "field_set": "Set",
                            "operator": "set_complete",
                        },
                    ],
                }
            ]
        )
        self.assertEqual(warnings, [])
        rows = self._rows(self.col_a)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0].field_definition, self.text)
        self.assertIsNone(rows[0].field_set)
        self.assertEqual(rows[1].field_set, self.fset)
        self.assertIsNone(rows[1].field_definition)

    def test_empty_names_count_as_absent(self):
        warnings = self._run(
            [
                {
                    "name": "A",
                    "entry_requirements": [
                        {"field": "", "field_set": "Set", "operator": "set_complete"},
                        {"field": "", "field_set": "", "operator": "filled"},
                    ],
                }
            ]
        )
        self.assertEqual(len(self._rows(self.col_a)), 1)
        self.assertEqual(
            warnings,
            [
                "Skipped an entry requirement on column 'A': '' is not a field or field set in this file."
            ],
        )

    def test_operator_the_field_type_cannot_take(self):
        warnings = self._run(
            [
                {
                    "name": "A",
                    "entry_requirements": [
                        {"field": "Text", "operator": "gt", "operand": 1},
                        {"field": "Amount", "operator": "min_count", "operand": 1},
                        {"field": "Tags", "operator": "satisfied"},
                    ],
                }
            ]
        )
        self.assertEqual(
            warnings,
            [
                "Skipped an entry requirement on column 'A': gt is not valid for a text field.",
                "Skipped an entry requirement on column 'A': min_count is not valid for a number field.",
                "Skipped an entry requirement on column 'A': satisfied is not valid for a multi_select field.",
            ],
        )
        self.assertEqual(self._rows(self.col_a), [])

    def test_bad_operand_is_skipped(self):
        warnings = self._run(
            [
                {
                    "name": "A",
                    "entry_requirements": [
                        {"field": "Amount", "operator": "gt", "operand": "abc"},
                        {"field": "Tags", "operator": "min_count", "operand": 0},
                        {"field": "Text", "operator": "filled", "operand": 3},
                        {"field_set": "Set", "operator": "gt"},
                    ],
                }
            ]
        )
        self.assertEqual(
            warnings,
            [
                "Skipped an entry requirement on column 'A': its operand is not valid for that operator."
            ]
            * 4,
        )
        self.assertEqual(self._rows(self.col_a), [])

    def test_skipped_rows_do_not_consume_a_position(self):
        warnings = self._run(
            [
                {
                    "name": "A",
                    "entry_enforcement": "hard",
                    "entry_requirements": [
                        {"field": "Nope", "operator": "filled"},
                        {"field": "Text", "operator": "filled"},
                        {"field": "Text", "operator": "gt", "operand": 1},
                        {"field": "Amount", "operator": "lt", "operand": 9},
                    ],
                }
            ]
        )
        self.assertEqual(len(warnings), 2)
        rows = self._rows(self.col_a)
        self.assertEqual(
            [(r.operator, r.position) for r in rows], [("filled", 0), ("lt", 1)]
        )
        self.col_a.refresh_from_db()
        self.assertEqual(self.col_a.entry_enforcement, "hard")

    def test_enforcement_needs_a_kept_row_and_a_mode(self):
        self._run(
            [
                {
                    "name": "A",
                    "entry_enforcement": "block",
                    "entry_requirements": [{"field": "Nope", "operator": "filled"}],
                },
                {
                    "name": "B",
                    "entry_requirements": [{"field": "Text", "operator": "filled"}],
                },
            ]
        )
        self.col_a.refresh_from_db()
        self.col_b.refresh_from_db()
        self.assertIsNone(self.col_a.entry_enforcement)
        self.assertIsNone(self.col_b.entry_enforcement)
        self.assertEqual(len(self._rows(self.col_b)), 1)

    def test_warnings_accumulate_across_columns(self):
        warnings = self._run(
            [
                {
                    "name": "A",
                    "entry_requirements": [{"field": "Nope", "operator": "filled"}],
                },
                {
                    "name": "B",
                    "entry_requirements": [
                        {"field": "Text", "operator": "gt", "operand": 1}
                    ],
                },
            ]
        )
        self.assertEqual(
            warnings,
            [
                "Skipped an entry requirement on column 'A': 'Nope' is not a field or field set in this file.",
                "Skipped an entry requirement on column 'B': gt is not valid for a text field.",
            ],
        )

    def test_each_column_starts_its_positions_at_zero(self):
        self._run(
            [
                {
                    "name": "A",
                    "entry_requirements": [{"field": "Text", "operator": "filled"}],
                },
                {
                    "name": "B",
                    "entry_requirements": [
                        {"field": "Text", "operator": "filled"},
                        {"field": "Amount", "operator": "filled"},
                    ],
                },
            ]
        )
        self.assertEqual([r.position for r in self._rows(self.col_a)], [0])
        self.assertEqual([r.position for r in self._rows(self.col_b)], [0, 1])

    def test_null_requirements_list(self):
        self.assertEqual(self._run([{"name": "A", "entry_requirements": None}]), [])

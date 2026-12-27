"""Class of service limits (#1103, ADR 0039): which limits apply, and where they refuse a card."""

from types import SimpleNamespace

from django.test import SimpleTestCase

from boards.services.class_limits import (
    CLASS_LIMIT_MAX, ClassLimitsInvalid, active_class_limits, card_class, clean_class_limits,
)

CHOICES = ["Expedite", "Fixed date", "Standard"]


class ActiveClassLimitsTests(SimpleTestCase):
    def active(self, stored, field_id=7):
        return active_class_limits(
            SimpleNamespace(class_of_service_field_id=field_id), SimpleNamespace(class_wip_limits=stored),
        )

    def test_only_the_boards_current_class_field_counts(self):
        stored = {"field": 7, "limits": {"Expedite": 1, "Standard": 4}}
        self.assertEqual(self.active(stored), {"Expedite": 1, "Standard": 4})
        self.assertEqual(self.active(stored, field_id=8), {})
        self.assertEqual(self.active(stored, field_id=None), {})
        # A board and a value that both lack a field do not match each other.
        self.assertEqual(self.active({"field": None, "limits": {"Expedite": 1}}, field_id=None), {})

    def test_a_malformed_value_is_no_limit_and_never_an_error(self):
        for stored in (
            None, [], "x", 5, {}, {"field": 7}, {"field": 7, "limits": None}, {"field": 7, "limits": ["Expedite"]},
            {"limits": {"Expedite": 1}},
            {"field": 7, "limits": {"Expedite": True, "A": "2", "B": 0, "C": -1, "D": None, "E": 1.5}},
        ):
            with self.subTest(stored=stored):
                self.assertEqual(self.active(stored), {})

    def test_a_card_or_a_board_without_a_class_field_has_no_class(self):
        # No database access is allowed here, so this also pins "no query".
        self.assertEqual(card_class(SimpleNamespace(class_of_service_field_id=None), SimpleNamespace(pk=1)), "")
        self.assertEqual(card_class(SimpleNamespace(class_of_service_field_id=7), SimpleNamespace(pk=None)), "")


class CleanClassLimitsTests(SimpleTestCase):
    field = SimpleNamespace(pk=7, field_type="dropdown", choices_json=CHOICES)

    def test_empty_limits_are_dropped_and_an_empty_map_is_null(self):
        value = {"field": 7, "limits": {"Expedite": 1, "Fixed date": 0, "Standard": None}}
        self.assertEqual(clean_class_limits(value, field=self.field), {"field": 7, "limits": {"Expedite": 1}})
        for limits in ({}, {"Expedite": 0}, {"Expedite": -3}, {"Expedite": None}):
            with self.subTest(limits=limits):
                self.assertIsNone(clean_class_limits({"field": 7, "limits": limits}, field=self.field))
        self.assertIsNone(clean_class_limits(None, field=self.field))
        self.assertIsNone(clean_class_limits(None, field=None))

    def test_bad_values_are_refused(self):
        for value, message in (
            ([], "null or an object"),
            ("x", "null or an object"),
            ({"field": 7}, "null or an object"),
            ({"field": 7, "limits": []}, "null or an object"),
            ({"field": 7, "limits": {}, "extra": 1}, "null or an object"),
            ({"field": 8, "limits": {"Expedite": 1}}, "class of service field"),
            ({"field": "7", "limits": {"Expedite": 1}}, "class of service field"),
            ({"field": True, "limits": {"Expedite": 1}}, "class of service field"),
            ({"field": 7, "limits": {"Nope": 1}}, '"Nope" is not a choice'),
            ({"field": 7, "limits": {"Nope": None}}, '"Nope" is not a choice'),
            ({"field": 7, "limits": {"Expedite": True}}, "whole number"),
            ({"field": 7, "limits": {"Expedite": "1"}}, "whole number"),
            ({"field": 7, "limits": {"Expedite": 1.5}}, "whole number"),
            ({"field": 7, "limits": {"Expedite": CLASS_LIMIT_MAX + 1}}, "at most"),
        ):
            with self.subTest(value=value), self.assertRaisesRegex(ClassLimitsInvalid, message):
                clean_class_limits(value, field=self.field)

    def test_no_class_field_refuses_any_limit(self):
        # The guard's absent input: without a class field there is nothing to match, so it refuses.
        with self.assertRaises(ClassLimitsInvalid):
            clean_class_limits({"field": 7, "limits": {"Expedite": 1}}, field=None)
        with self.assertRaises(ClassLimitsInvalid):
            clean_class_limits({"field": None, "limits": {"Expedite": 1}}, field=None)

    def test_a_field_retyped_away_from_dropdown_has_no_choices(self):
        text = SimpleNamespace(pk=7, field_type="text", choices_json=CHOICES)
        with self.assertRaisesRegex(ClassLimitsInvalid, "not a choice"):
            clean_class_limits({"field": 7, "limits": {"Expedite": 1}}, field=text)

    def test_the_stored_value_sent_back_is_accepted_even_when_inert(self):
        stored = {"field": 9, "limits": {"Old": 2}}
        self.assertEqual(clean_class_limits(dict(stored), field=self.field, stored=stored), stored)
        with self.assertRaises(ClassLimitsInvalid):
            clean_class_limits({"field": 9, "limits": {"Old": 3}}, field=self.field, stored=stored)

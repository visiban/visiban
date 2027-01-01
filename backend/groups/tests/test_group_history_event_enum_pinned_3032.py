"""Pin the group History event vocabulary (#3032).

A group's History tab stays in the OSS core only because it records a *closed
set* of events, the same class as the group health history. A growing, "record
everything" vocabulary, arbitrary diffs, retention settings or an export are
the Enterprise compliance log. This test makes every change to the enum a
deliberate one: run ``enterprise-check`` on an addition first, then add it here
and to ``docs/api/group-move-history.md``. Never remove or rename a value: stored rows keep
it verbatim and ``GET /api/v1/groups/{id}/history/`` returns it.
"""
from django.test import SimpleTestCase

from groups.models import GroupHistoryEntry, GroupHistoryEvent

PINNED_EVENTS = {"group.moved", "group.role_changed"}


class GroupHistoryEventEnumPinnedTests(SimpleTestCase):
    def test_event_values_are_the_pinned_closed_set(self):
        self.assertEqual(set(GroupHistoryEvent.values), PINNED_EVENTS)

    def test_model_field_uses_the_enum(self):
        field = GroupHistoryEntry._meta.get_field("event")
        self.assertEqual(set(dict(field.choices)), PINNED_EVENTS)

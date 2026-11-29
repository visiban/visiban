"""Kills the ``null=True`` mutant of ``CardMovement.entry_unmet`` (#2771).

The rest of the #2771 survivors in ``services/cards.py`` (entry requirements,
force overrides, placement constraints) are killed by the 1.3 feature suites
that ``mutmut_config.py`` now lists; this file holds the one survivor none of
the movement-record suites reach. With ``null=False`` Django drops the
``IS NOT NULL`` clause from ``exclude(entry_unmet=...)``, so a movement with no
Warn record vanishes from the result; asserting it is still returned pins
``null=True`` (same pattern as ``test_movement_mutation_gaps_2517.py``).
"""

from unittest.mock import patch

from django.test import TestCase

from boards.models import CardMovement
from boards.tests.conftest import (
    _make_board,
    _make_card,
    _make_column,
    _make_swimlane,
    _make_user,
)


class EntryUnmetNullableTests(TestCase):
    def test_movement_without_a_warn_record_survives_exclude(self):
        with patch("boards.broadcast.broadcast_board_event"):
            owner = _make_user("null_unmet_owner")
            board = _make_board(owner)
            col = _make_column(board, "A", 0)
            lane = _make_swimlane(board, "L", 0)
            card = _make_card(col, lane, title="Subject")
        movement = CardMovement.objects.create(
            card=card,
            from_column=col,
            to_column=col,
            moved_by=owner,
        )
        self.assertIsNone(movement.entry_unmet)
        self.assertIn(
            movement.pk,
            CardMovement.objects.exclude(entry_unmet=[{"x": 1}]).values_list(
                "pk", flat=True
            ),
        )

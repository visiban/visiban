"""#2712: materializing lane tiers never flashes a field to Hidden on another client.

Another client applies the server's frames one at a time, resolving the tiers
after each. These tests capture the frames a real write sends, in the order it
sends them, replay them over the board the client held before the write, and
resolve after every frame with :func:`resolve_tiers` (the Python half of the
parity pair; ``laneFieldTiersParity.test.ts`` pins the TypeScript half to it).
No cap or event order is assumed: both come from what the write sent.
"""

from unittest.mock import patch

from django.test import TestCase
from rest_framework.test import APIClient

from boards.models import SwimlaneCustomFieldDefinition
from boards.services import lane_field_tiers as tiers
from boards.tests.conftest import _make_board, _make_column, _make_user

BULK = "swimlane_custom_field.bulk_updated"
ROW = "swimlane_custom_field.updated"


def _replay(rows, cap, frames):
    """Apply *frames* as the web client does; return the tiers after each one.

    ``rows`` maps id to ``{id, position, band_visibility}``; ``cap`` is the cap the
    client held. Mirrors BoardView: ``board.updated`` merges the cap, the bulk
    frame replaces every row it lists, a row frame replaces its row.
    """
    rows = dict(rows)
    seen = [("before", tiers.resolve_tiers(rows.values(), cap))]
    for event, data in frames:
        if event == "board.updated":
            cap = data.get("lane_details_cap", cap)
        elif event == BULK:
            for r in data["swimlane_custom_fields"]:
                rows[r["id"]] = _slim(r)
        elif event == ROW:
            rows[data["id"]] = _slim(data)
        else:
            continue
        seen.append((event, tiers.resolve_tiers(rows.values(), cap)))
    return seen


def _slim(row):
    return {"id": row["id"], "position": row["position"], "band_visibility": row["band_visibility"]}


def _flashes(seen):
    """Fields the final state puts in Band or Details that some frame showed as Hidden."""
    final = seen[-1][1]
    return [
        (i, event, fid)
        for i, (event, resolved) in enumerate(seen)
        for fid, tier in resolved.items()
        if tier == tiers.HIDDEN and final[fid] != tiers.HIDDEN
    ]


class LaneTierEventOrderTests(TestCase):
    def setUp(self):
        self._p = patch("boards.broadcast.broadcast_board_event")
        self.broadcast = self._p.start()
        self.admin = _make_user("tier_admin_2712")
        self.client = APIClient()
        self.client.force_authenticate(self.admin)

    def tearDown(self):
        self._p.stop()

    def _board(self, n, cap):
        board = _make_board(self.admin, name=f"Tiers {n}/{cap}")
        _make_column(board, "Todo", 0, allow_card_creation=True)
        board.lane_details_cap = cap
        board.save(update_fields=["lane_details_cap"])
        defs = [
            SwimlaneCustomFieldDefinition.objects.create(
                board=board, name=f"F{i}", position=i, band_visibility=None, is_admin_only=False
            )
            for i in range(n)
        ]
        held = {d.id: {"id": d.id, "position": d.position, "band_visibility": None} for d in defs}
        return board, defs, held

    def _frames(self, write):
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            r = write()
        self.assertIn(r.status_code, (200, 201), getattr(r, "data", r))
        return [(c.args[1], c.args[2]) for c in self.broadcast.call_args_list]

    def test_the_first_tier_write_never_flashes_hidden_for_any_size_or_stored_cap(self):
        # The acceptance matrix: 3 to 20 fields, every stored cap. The admin's write
        # puts the first field on the band, which is where it already resolves.
        for n in range(3, 21):
            for cap in tiers.LANE_DETAILS_CAP_OPTIONS:
                with self.subTest(fields=n, cap=cap):
                    board, defs, held = self._board(n, cap)
                    frames = self._frames(lambda: self.client.patch(
                        f"/api/v1/boards/{board.id}/swimlane-custom-fields/{defs[0].id}/",
                        {"band_visibility": "band"}, format="json",
                    ))
                    seen = _replay(held, cap, frames)
                    self.assertEqual(_flashes(seen), [], [e for e, _d in frames])
                    # The replay ends where the server did.
                    stored = dict(
                        SwimlaneCustomFieldDefinition.objects.filter(board=board)
                        .values_list("id", "band_visibility")
                    )
                    self.assertEqual(seen[-1][1], stored)

    def test_a_cap_change_that_only_just_fits_never_flashes_hidden(self):
        # 14 unset fields, cap 6: the admin picks 12, which holds the 12 Details fields exactly.
        board, _defs, held = self._board(14, 6)
        frames = self._frames(lambda: self.client.patch(
            f"/api/v1/boards/{board.id}/", {"lane_details_cap": 12}, format="json",
        ))
        self.assertIn(BULK, [e for e, _d in frames])
        self.assertEqual(_flashes(_replay(held, 6, frames)), [])

    def test_a_create_on_an_unset_board_never_flashes_hidden(self):
        # 14 unset fields, cap 12: the create materializes first, then adds the 15th.
        board, _defs, held = self._board(14, 12)
        frames = self._frames(lambda: self.client.post(
            f"/api/v1/boards/{board.id}/swimlane-custom-fields/",
            {"name": "New", "field_type": "text"}, format="json",
        ))
        # The created row is not one the client held; the replay only resolves rows it holds.
        self.assertEqual(_flashes(_replay(held, 12, [f for f in frames if f[0] != "swimlane_custom_field.created"])), [])

    def test_the_bulk_frame_comes_first_and_carries_every_changed_row(self):
        board, defs, held = self._board(14, 12)
        frames = self._frames(lambda: self.client.patch(
            f"/api/v1/boards/{board.id}/swimlane-custom-fields/{defs[0].id}/",
            {"band_visibility": "band"}, format="json",
        ))
        names = [e for e, _d in frames]
        bulk_at = names.index(BULK)
        self.assertEqual(names.count(BULK), 1)
        self.assertLess(bulk_at, names.index(ROW), names)
        bulk_rows = frames[bulk_at][1]["swimlane_custom_fields"]
        self.assertEqual([r["id"] for r in bulk_rows], [d.id for d in defs])
        # Every field the bulk frame carries still gets its own row frame, the same payload,
        # for clients and webhook consumers that predate the bulk event.
        row_frames = [d for e, d in frames[bulk_at + 1:] if e == ROW]
        self.assertEqual(row_frames[:len(bulk_rows)], bulk_rows)
        # Full serializer rows, not ids: a client applies them without a fetch.
        self.assertIn("band_visibility", bulk_rows[0])
        self.assertIn("name", bulk_rows[0])
        self.assertEqual(len(held), 14)

    def test_without_the_bulk_frame_the_row_frames_alone_would_flash(self):
        # The control: the same 14-field write, replayed as a client that predates the bulk
        # event sees it, still shows the #2712 flash. Proves the replay can see the bug.
        board, defs, held = self._board(14, 12)
        frames = self._frames(lambda: self.client.patch(
            f"/api/v1/boards/{board.id}/swimlane-custom-fields/{defs[0].id}/",
            {"band_visibility": "band"}, format="json",
        ))
        legacy = [f for f in frames if f[0] != BULK]
        self.assertNotEqual(_flashes(_replay(held, 12, legacy)), [])

    def test_a_materialized_board_sends_no_bulk_frame(self):
        board, defs, _held = self._board(4, 6)
        for d, t in zip(defs, ["band", "band", "details", "details"]):
            d.band_visibility = t
            d.save(update_fields=["band_visibility"])
        frames = self._frames(lambda: self.client.patch(
            f"/api/v1/boards/{board.id}/swimlane-custom-fields/{defs[2].id}/",
            {"band_visibility": "hidden"}, format="json",
        ))
        self.assertNotIn(BULK, [e for e, _d in frames])

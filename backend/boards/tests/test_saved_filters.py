"""Tests for the saved-filter endpoints on BoardViewSet.

Coverage:
- GET  /api/boards/{id}/saved-filters/  — list
- POST /api/boards/{id}/saved-filters/  — create
- DELETE /api/boards/{id}/saved-filters/{filter_pk}/ — delete
- RBAC: viewer can read, save, and delete their own filters
- Isolation: user A cannot see or delete user B's filters
- Validation: missing name, missing state_json, non-dict state_json, name too long
- Duplicate name returns 400
- Non-member (outsider) gets 404
- Unauthenticated returns 401
"""

from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import Board, BoardMembership, SavedFilter


SIMPLE_STATE = {
    "search": "bug",
    "assigneeIds": [1],
    "labelIds": [],
    "priorities": ["high"],
    "dueDate": None,
}


def _make_board(owner, name="Board"):
    board = Board.objects.create(name=name, owner=owner)
    BoardMembership.objects.create(board=board, user=owner, role=BoardMembership.Role.ADMIN)
    return board


class SavedFilterListCreateTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="alice", password="pass")
        self.other = User.objects.create_user(username="bob", password="pass")
        self.board = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = f"/api/v1/boards/{self.board.id}/saved-filters/"

    # --- list ---

    def test_list_returns_empty_for_new_board(self):
        r = self.client.get(self.url)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.data, [])

    def test_list_returns_only_own_filters(self):
        # Create a filter for alice
        SavedFilter.objects.create(
            user=self.user, board=self.board, name="My filter", state_json=SIMPLE_STATE
        )
        # Create a filter for bob (as board admin adding bob)
        BoardMembership.objects.create(board=self.board, user=self.other, role=BoardMembership.Role.MEMBER)
        SavedFilter.objects.create(
            user=self.other, board=self.board, name="Bob filter", state_json=SIMPLE_STATE
        )

        r = self.client.get(self.url)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        names = [f["name"] for f in r.data]
        self.assertIn("My filter", names)
        self.assertNotIn("Bob filter", names)

    def test_list_returns_expected_fields(self):
        SavedFilter.objects.create(
            user=self.user, board=self.board, name="Alpha", state_json=SIMPLE_STATE
        )
        r = self.client.get(self.url)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        entry = r.data[0]
        self.assertIn("id", entry)
        self.assertIn("name", entry)
        self.assertIn("state_json", entry)
        self.assertIn("created_at", entry)
        # Sensitive fields must not be exposed
        self.assertNotIn("user", entry)
        self.assertNotIn("board", entry)

    # --- create ---

    def test_create_happy_path(self):
        r = self.client.post(
            self.url, {"name": "Sprint view", "state_json": SIMPLE_STATE}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertEqual(r.data["name"], "Sprint view")
        self.assertEqual(r.data["state_json"], SIMPLE_STATE)
        self.assertTrue(SavedFilter.objects.filter(user=self.user, board=self.board, name="Sprint view").exists())

    def test_create_missing_name_returns_400(self):
        r = self.client.post(self.url, {"state_json": SIMPLE_STATE}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("name", r.data["detail"])

    def test_create_empty_name_returns_400(self):
        r = self.client.post(self.url, {"name": "   ", "state_json": SIMPLE_STATE}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_create_non_string_name_returns_400(self):
        # Regression (#1120 schema-fuzz): a bool/int/list name used to reach
        # `.strip()` unguarded and crash with AttributeError instead of 400.
        r = self.client.post(self.url, {"name": True, "state_json": SIMPLE_STATE}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_create_non_dict_body_returns_400_not_500(self):
        """A top-level JSON list (or other non-mapping) body must not crash
        `request.data.get(...)` with AttributeError — same bug class as
        CardViewSet.move and GroupViewSet.transfer_ownership (#1120 schema-fuzz)."""
        r = self.client.post(self.url, ["not", "a", "dict"], format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_create_name_too_long_returns_400(self):
        long_name = "x" * 101
        r = self.client.post(self.url, {"name": long_name, "state_json": SIMPLE_STATE}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_create_name_with_nul_returns_400_not_500(self):
        """Postgres rejects U+0000 in a text column (DataError -> 500); the view
        bypasses serializer field validation, so it must check ``name`` itself."""
        r = self.client.post(self.url, {"name": "a\u0000b", "state_json": SIMPLE_STATE}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("NUL", r.data["detail"])
        self.assertFalse(SavedFilter.objects.filter(user=self.user, board=self.board).exists())

    def test_create_missing_state_json_returns_400(self):
        r = self.client.post(self.url, {"name": "Nostate"}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("state_json", r.data["detail"])

    def test_create_non_dict_state_json_returns_400(self):
        r = self.client.post(self.url, {"name": "Bad", "state_json": ["list"]}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_create_oversized_state_json_returns_400(self):
        """state_json payloads larger than 64 KB must be rejected.

        Uses a valid v1 key (``search``) with a huge string value so the size
        check is the reason for rejection, not the shape validator (#698).
        """
        big_state = {"search": "x" * 70_000}
        r = self.client.post(self.url, {"name": "Huge", "state_json": big_state}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("64 KB", r.data["detail"])

    def test_create_state_json_at_limit_is_accepted(self):
        """A state_json payload right under 64 KB should be accepted."""
        ok_state = {"search": "x" * 60_000}
        r = self.client.post(self.url, {"name": "Ok size", "state_json": ok_state}, format="json")
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)

    def test_create_duplicate_name_returns_400(self):
        self.client.post(self.url, {"name": "Dupe", "state_json": SIMPLE_STATE}, format="json")
        r = self.client.post(self.url, {"name": "Dupe", "state_json": SIMPLE_STATE}, format="json")
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("already exists", r.data["detail"])

    def test_create_non_member_is_denied(self):
        # Callers with no access to the board get 404, the same answer as a
        # board that does not exist (get_board_for_user).
        outsider = User.objects.create_user(username="charlie", password="pass")
        c = APIClient()
        c.force_authenticate(outsider)
        r = c.post(self.url, {"name": "Outsider", "state_json": SIMPLE_STATE}, format="json")
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)

    def test_create_unauthenticated_returns_401(self):
        anon = APIClient()
        r = anon.post(self.url, {"name": "Anon", "state_json": SIMPLE_STATE}, format="json")
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)


class SavedFilterDeleteTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="alice", password="pass")
        self.other = User.objects.create_user(username="bob", password="pass")
        self.board = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _delete_url(self, filter_pk):
        return f"/api/v1/boards/{self.board.id}/saved-filters/{filter_pk}/"

    def test_delete_own_filter(self):
        sf = SavedFilter.objects.create(
            user=self.user, board=self.board, name="To delete", state_json=SIMPLE_STATE
        )
        r = self.client.delete(self._delete_url(sf.pk))
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertFalse(SavedFilter.objects.filter(pk=sf.pk).exists())

    def test_delete_other_users_filter_returns_404(self):
        # bob's filter on the same board — alice must not be able to delete it
        BoardMembership.objects.create(board=self.board, user=self.other, role=BoardMembership.Role.MEMBER)
        sf = SavedFilter.objects.create(
            user=self.other, board=self.board, name="Bob only", state_json=SIMPLE_STATE
        )
        r = self.client.delete(self._delete_url(sf.pk))
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)
        # Filter must still exist
        self.assertTrue(SavedFilter.objects.filter(pk=sf.pk).exists())

    def test_delete_nonexistent_filter_returns_404(self):
        r = self.client.delete(self._delete_url(9999))
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)

    def test_delete_unauthenticated_returns_401(self):
        sf = SavedFilter.objects.create(
            user=self.user, board=self.board, name="Auth test", state_json=SIMPLE_STATE
        )
        anon = APIClient()
        r = anon.delete(self._delete_url(sf.pk))
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)


class SavedFilterStateVersionTests(TestCase):
    """Coverage for the state_version column and state_json shape validation (#698).

    The versioning scheme lets the frontend dispatch to version-specific readers
    when the FilterState shape changes non-additively; the shape validator
    prevents malformed payloads (including ones from a future import flow)
    from landing in the DB.
    """

    def setUp(self):
        self.user = User.objects.create_user(username="alice", password="pass")
        self.board = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = f"/api/v1/boards/{self.board.id}/saved-filters/"

    def test_state_version_defaults_to_1_when_omitted(self):
        r = self.client.post(
            self.url, {"name": "Default", "state_json": SIMPLE_STATE}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertEqual(r.data["state_version"], 1)

    def test_state_version_round_trips_on_create(self):
        r = self.client.post(
            self.url,
            {"name": "V1 explicit", "state_json": SIMPLE_STATE, "state_version": 1},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertEqual(r.data["state_version"], 1)

    def test_state_version_accepted_from_newer_client(self):
        """A mixed-version deploy where a newer client posts a higher version
        to an older server must not lose the user's save — we accept unknown
        higher versions rather than rejecting them."""
        r = self.client.post(
            self.url,
            {"name": "Future", "state_json": SIMPLE_STATE, "state_version": 99},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertEqual(r.data["state_version"], 99)

    def test_state_version_above_smallint_rejected(self):
        """The column is a smallint; an oversized value must be a 400, not a 500 (#1919)."""
        for bad in (32768, 2**31):
            r = self.client.post(
                self.url,
                {"name": f"Huge {bad}", "state_json": SIMPLE_STATE, "state_version": bad},
                format="json",
            )
            self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_state_version_max_smallint_accepted(self):
        r = self.client.post(
            self.url,
            {"name": "Max", "state_json": SIMPLE_STATE, "state_version": 32767},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)

    def test_state_version_zero_rejected(self):
        r = self.client.post(
            self.url,
            {"name": "Bad version", "state_json": SIMPLE_STATE, "state_version": 0},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_list_includes_state_version(self):
        SavedFilter.objects.create(
            user=self.user, board=self.board, name="V1", state_json=SIMPLE_STATE
        )
        r = self.client.get(self.url)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertEqual(r.data[0]["state_version"], 1)

    def test_existing_row_backfills_state_version(self):
        """Rows created before migration 0046 backfill to 1 via the column default."""
        sf = SavedFilter.objects.create(
            user=self.user, board=self.board, name="Old", state_json=SIMPLE_STATE
        )
        sf.refresh_from_db()
        self.assertEqual(sf.state_version, 1)

    # --- state_json shape validation ---

    def test_unknown_key_rejected(self):
        bad_state = {**SIMPLE_STATE, "mysteryKey": "oops"}
        r = self.client.post(
            self.url, {"name": "Typo", "state_json": bad_state}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Unknown keys", r.data["detail"])

    def test_search_wrong_type_rejected(self):
        bad_state = {**SIMPLE_STATE, "search": 123}
        r = self.client.post(
            self.url, {"name": "Bad search", "state_json": bad_state}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_assignee_ids_non_integer_rejected(self):
        bad_state = {**SIMPLE_STATE, "assigneeIds": ["not-an-int"]}
        r = self.client.post(
            self.url, {"name": "Bad assignee", "state_json": bad_state}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_priorities_unknown_value_rejected(self):
        bad_state = {**SIMPLE_STATE, "priorities": ["catastrophic"]}
        r = self.client.post(
            self.url, {"name": "Bad prio", "state_json": bad_state}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_due_date_unknown_value_rejected(self):
        bad_state = {**SIMPLE_STATE, "dueDate": "next_year"}
        r = self.client.post(
            self.url, {"name": "Bad due", "state_json": bad_state}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_due_date_null_accepted(self):
        """None is the frontend's 'no filter' value and must round-trip."""
        state = {**SIMPLE_STATE, "dueDate": None}
        r = self.client.post(
            self.url, {"name": "Null due", "state_json": state}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)

    def test_due_range_valid_entries_accepted_and_round_trip(self):
        """#2742 — every Custom range the client may save, from the shared fixture."""
        import json
        from pathlib import Path

        fixture = json.loads((Path(__file__).parent / "fixtures" / "filter_state_keys.json").read_text())
        from boards.serializers import SavedFilterSerializer

        self.assertEqual(set(fixture["dueRangeKeys"]), SavedFilterSerializer._DUE_RANGE_KEYS)
        for i, rng in enumerate(fixture["dueRangeValidEntries"]):
            with self.subTest(rng=rng):
                state = {**SIMPLE_STATE, "dueDate": None, "dueRange": rng}
                r = self.client.post(self.url, {"name": f"Range {i}", "state_json": state}, format="json")
                self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
                self.assertEqual(r.data["state_json"]["dueRange"], rng)

    def test_due_range_malformed_rejected(self):
        """#2742 — not an object, an unknown key, a non-string, or not a real date."""
        cases = {
            "list": ["2026-03-01"],
            "string": "2026-03-01..2026-03-31",
            "null": None,
            "unknown key": {"from": "2026-03-01", "until": "2026-03-31"},
            "number": {"from": 20260301},
            "not a date": {"to": "2026-02-30"},
            "datetime": {"from": "2026-03-01T00:00:00"},
            "short form": {"from": "20260301"},
            "iso week": {"from": "2026-W09-1"},
            "empty string": {"from": ""},
        }
        for label, rng in cases.items():
            with self.subTest(label):
                state = {**SIMPLE_STATE, "dueRange": rng}
                r = self.client.post(self.url, {"name": "Bad range", "state_json": state}, format="json")
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_filter_saved_before_due_range_still_loads(self):
        """#2742 is additive: a pre-1.3 payload without dueRange saves and reads back unchanged."""
        r = self.client.post(self.url, {"name": "Old", "state_json": SIMPLE_STATE}, format="json")
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertNotIn("dueRange", r.data["state_json"])
        listed = self.client.get(self.url).json()
        self.assertEqual(listed[0]["state_json"], SIMPLE_STATE)

    def test_partial_state_json_accepted(self):
        """All v1 keys are optional — a payload with only some keys is valid."""
        r = self.client.post(
            self.url,
            {"name": "Partial", "state_json": {"search": "bug"}},
            format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)


class SavedFilterViewerRbacTests(TestCase):
    """Viewer-role members can list, create, and delete their own saved filters."""

    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="pass")
        self.viewer = User.objects.create_user(username="viewer", password="pass")
        self.board = _make_board(self.owner)
        BoardMembership.objects.create(
            board=self.board, user=self.viewer, role=BoardMembership.Role.VIEWER
        )
        self.client = APIClient()
        self.client.force_authenticate(self.viewer)
        self.url = f"/api/v1/boards/{self.board.id}/saved-filters/"

    def test_viewer_can_list_saved_filters(self):
        r = self.client.get(self.url)
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_viewer_can_create_saved_filter(self):
        r = self.client.post(
            self.url, {"name": "Viewer preset", "state_json": SIMPLE_STATE}, format="json"
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)

    def test_viewer_can_delete_own_saved_filter(self):
        sf = SavedFilter.objects.create(
            user=self.viewer, board=self.board, name="Viewer preset", state_json=SIMPLE_STATE
        )
        r = self.client.delete(f"/api/v1/boards/{self.board.id}/saved-filters/{sf.pk}/")
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)


# Shaped exactly like the frontend's EMPTY_FILTER (FilterBar.tsx) — the payload
# useSavedFilters always posts. #2213: every save was a 400 because the
# serializer did not know customFields / visibleCustomFieldFilterIds.
EMPTY_FILTER_STATE = {
    "search": "",
    "assigneeIds": [],
    "labelIds": [],
    "priorities": [],
    "dueDate": None,
    "customFields": {},
    "visibleCustomFieldFilterIds": [],
    "blockedOnly": False,
}


class SavedFilterCustomFieldStateTests(TestCase):
    """#2213 — customFields / visibleCustomFieldFilterIds accepted and bounded."""

    def setUp(self):
        self.user = User.objects.create_user(username="alice", password="pass")
        self.board = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = f"/api/v1/boards/{self.board.id}/saved-filters/"

    def _post(self, state):
        return self.client.post(self.url, {"name": "F", "state_json": state}, format="json")

    def test_empty_filter_payload_saves(self):
        r = self._post(EMPTY_FILTER_STATE)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["state_json"], EMPTY_FILTER_STATE)

    def test_populated_custom_fields_round_trip(self):
        state = {
            **EMPTY_FILTER_STATE,
            "customFields": {
                "12": {"kind": "text", "query": "acme"},
                "13": {"kind": "number", "equals": "5"},
                "14": {"kind": "date", "equals": "2026-11-13"},
                "15": {"kind": "choice", "values": ["a", "b"]},
                "16": {"kind": "multi_choice", "values": ["x"]},
            },
            "visibleCustomFieldFilterIds": [12, 13],
        }
        r = self._post(state)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        listed = self.client.get(self.url).data
        self.assertEqual(listed[0]["state_json"], state)

    def test_invalid_custom_field_payloads_rejected_with_string_detail(self):
        long_str = "x" * 501
        cases = {
            "customFields not a dict": {"customFields": []},
            "non-digit key": {"customFields": {"abc": {"kind": "text", "query": ""}}},
            "unicode digit key": {"customFields": {"٣": {"kind": "text", "query": ""}}},
            "entry not a dict": {"customFields": {"1": "text"}},
            "unknown kind": {"customFields": {"1": {"kind": "bogus"}}},
            "missing kind": {"customFields": {"1": {"query": "a"}}},
            "text query not str": {"customFields": {"1": {"kind": "text", "query": 5}}},
            "text query too long": {"customFields": {"1": {"kind": "text", "query": long_str}}},
            "equals not str": {"customFields": {"1": {"kind": "number", "equals": 5}}},
            "choice values not list": {"customFields": {"1": {"kind": "choice", "values": "a"}}},
            "choice value not str": {"customFields": {"1": {"kind": "choice", "values": [1]}}},
            "choice value too long": {"customFields": {"1": {"kind": "multi_choice", "values": [long_str]}}},
            "too many values": {"customFields": {"1": {"kind": "choice", "values": ["a"] * 51}}},
            "too many entries": {
                "customFields": {str(i): {"kind": "text", "query": ""} for i in range(51)}
            },
            "ids not list": {"visibleCustomFieldFilterIds": "1"},
            "ids bool": {"visibleCustomFieldFilterIds": [True]},
            "ids str": {"visibleCustomFieldFilterIds": ["1"]},
            "too many ids": {"visibleCustomFieldFilterIds": list(range(51))},
        }
        for label, extra in cases.items():
            with self.subTest(label):
                r = self._post({**EMPTY_FILTER_STATE, **extra})
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIsInstance(r.data["detail"], str)

    def test_frontend_filter_state_keys_match_serializer(self):
        """Parity pin: the shared fixture lists FilterState's keys; the Vitest
        in src/test/savedFilterKeysParity.test.ts asserts the same list
        against EMPTY_FILTER. Drift on either side fails CI."""
        import json
        from pathlib import Path

        from boards.serializers import SavedFilterSerializer

        fixture = Path(__file__).parent / "fixtures" / "filter_state_keys.json"
        keys = json.loads(fixture.read_text())["keys"]
        self.assertEqual(set(keys), SavedFilterSerializer._STATE_V1_KEYS)

    def test_lane_filter_limits_match_shared_fixture(self):
        """The lane-filter bounds are duplicated in laneFilter.ts; the shared
        fixture pins both copies (the Vitest parity test reads the same file)."""
        import json
        from pathlib import Path

        from boards.serializers import SavedFilterSerializer as S

        fixture = Path(__file__).parent / "fixtures" / "filter_state_keys.json"
        limits = json.loads(fixture.read_text())["laneFilterLimits"]
        self.assertEqual(
            limits,
            {
                "maxItems": S._LANE_MAX_ITEMS,
                "maxRules": S._LANE_MAX_RULES,
                "maxString": S._CF_MAX_STRING,
                "maxId": S._LANE_MAX_ID,
                "maxValues": S._LANE_MAX_VALUES,
            },
        )

    def test_lane_builtin_fields_match_shared_fixture(self):
        """#2336 — LANE_BUILTIN_FIELDS in laneFilter.ts and the serializer's
        _LANE_BUILTIN_FIELDS are pinned by the same fixture."""
        import json
        from pathlib import Path

        from boards.serializers import SavedFilterSerializer as S

        fixture = Path(__file__).parent / "fixtures" / "filter_state_keys.json"
        builtins = json.loads(fixture.read_text())["laneBuiltinFields"]
        self.assertEqual(set(builtins), S._LANE_BUILTIN_FIELDS)
        self.assertEqual(len(builtins), len(S._LANE_BUILTIN_FIELDS))

    def test_lane_filter_ops_match_shared_fixture(self):
        """#2247 — the frontend LANE_FILTER_OPS is pinned to _LANE_OPS through
        the same fixture (Vitest parity test)."""
        import json
        from pathlib import Path

        from boards.serializers import SavedFilterSerializer as S

        fixture = Path(__file__).parent / "fixtures" / "filter_state_keys.json"
        ops = json.loads(fixture.read_text())["laneFilterOps"]
        self.assertEqual(set(ops), S._LANE_OPS)
        self.assertEqual(len(ops), len(S._LANE_OPS))

    def test_health_status_values_match_shared_fixture(self):
        """The frontend HEALTH_STATUS_VALUES is pinned to HealthStatus.values
        through the same fixture (Vitest parity test)."""
        import json
        from pathlib import Path

        from groups.models import HealthStatus

        fixture = Path(__file__).parent / "fixtures" / "filter_state_keys.json"
        values = json.loads(fixture.read_text())["healthStatusValues"]
        self.assertEqual(set(values), set(HealthStatus.values))
        self.assertEqual(len(values), len(HealthStatus.values))

    def test_lane_filter_keys_match_shared_fixture(self):
        """#2214 — the laneFilter object accepts exactly the fixture's keys
        (the Vitest parity test pins sanitizeLaneFilter to the same list)."""
        import json
        from pathlib import Path

        from rest_framework import serializers as drf

        from boards.serializers import SavedFilterSerializer as S

        fixture = Path(__file__).parent / "fixtures" / "filter_state_keys.json"
        keys = json.loads(fixture.read_text())["laneFilterKeys"]
        full = {"items": [], "hideUnmatched": True}
        self.assertEqual(set(keys), set(full))
        S()._validate_lane_filter(full)
        for extra in ("bogus", "hide_unmatched"):
            with self.assertRaises(drf.ValidationError):
                S()._validate_lane_filter({**full, extra: True})

    def test_unhashable_values_are_400_not_500(self):
        for label, extra in {
            "kind list": {"customFields": {"1": {"kind": []}}},
            "kind dict": {"customFields": {"1": {"kind": {}}}},
            "priority list": {"priorities": [[]]},
            "dueDate list": {"dueDate": []},
        }.items():
            with self.subTest(label):
                r = self._post({**EMPTY_FILTER_STATE, **extra})
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIsInstance(r.data["detail"], str)

    def test_nul_characters_are_400_not_500(self):
        """Postgres jsonb rejects U+0000 (DataError -> 500); guard in the serializer."""
        nul = "a\u0000b"
        for label, extra in {
            "search": {"search": nul},
            "text query": {"customFields": {"1": {"kind": "text", "query": nul}}},
            "equals": {"customFields": {"1": {"kind": "number", "equals": nul}}},
            "choice value": {"customFields": {"1": {"kind": "choice", "values": ["ok", nul]}}},
        }.items():
            with self.subTest(label):
                r = self._post({**EMPTY_FILTER_STATE, **extra})
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIsInstance(r.data["detail"], str)
                self.assertIn("NUL", r.data["detail"])


def _filter_fixture():
    import json
    from pathlib import Path

    return json.loads((Path(__file__).parent / "fixtures" / "filter_state_keys.json").read_text())


class SavedFilterNumberOperatorStateTests(TestCase):
    """#2357 — number custom-field entries accept op/min/max additively."""

    def setUp(self):
        self.user = User.objects.create_user(username="nora", password="pass")
        self.board = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = f"/api/v1/boards/{self.board.id}/saved-filters/"

    def _post(self, entry, name="F"):
        return self.client.post(
            self.url,
            {"name": name, "state_json": {**EMPTY_FILTER_STATE, "customFields": {"7": entry}}},
            format="json",
        )

    def test_number_ops_match_shared_fixture(self):
        from boards.serializers import SavedFilterSerializer as S

        self.assertEqual(set(_filter_fixture()["numberFilterOps"]), S._CF_NUMBER_OPS)

    def test_valid_number_entries_save_and_round_trip(self):
        """Includes legacy equals-only and min > max (an empty-result filter, not a 400)."""
        for i, entry in enumerate(_filter_fixture()["numberFilterValidEntries"]):
            with self.subTest(entry=entry):
                r = self._post(entry, name=f"F{i}")
                self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
                self.assertEqual(r.data["state_json"]["customFields"]["7"], entry)
                # saved-filters/<id>/ is DELETE-only, so round-trip via the list.
                listed = self.client.get(self.url)
                self.assertEqual(listed.status_code, status.HTTP_200_OK)
                saved = next(f for f in listed.data if f["id"] == r.data["id"])
                self.assertEqual(saved["state_json"]["customFields"]["7"], entry)

    def test_invalid_number_operator_payloads_rejected_with_string_detail(self):
        long_str = "1" * 501
        base = {"kind": "number", "equals": ""}
        cases = {
            "unknown op": {**base, "op": "gte"},
            "op list": {**base, "op": []},
            "op dict": {**base, "op": {}},
            "op int": {**base, "op": 1},
            "op null": {**base, "op": None},
            "min not str": {**base, "op": "between", "min": 3},
            "max not str": {**base, "op": "between", "max": [8]},
            "min too long": {**base, "op": "between", "min": long_str},
            "max too long": {**base, "op": "between", "min": "1", "max": long_str},
            "min NUL": {**base, "op": "between", "min": "1\u00002"},
            "max NUL": {**base, "op": "between", "max": "1\u00002"},
            "between no bounds": {**base, "op": "between"},
            "between empty bounds": {**base, "op": "between", "min": "", "max": ""},
            "between whitespace bounds": {**base, "op": "between", "min": " ", "max": "\t"},
            "equals missing": {"kind": "number", "op": "empty"},
        }
        for i, (label, entry) in enumerate(cases.items()):
            with self.subTest(label):
                # Unique name per case: a wrongly saved case must not mask later
                # ones with a duplicate-name 400.
                r = self._post(entry, name=f"Invalid{i}")
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIsInstance(r.data["detail"], str)

    def test_non_eq_op_with_filled_equals_rejected(self):
        """#3051 — a pre-#2357 SPA reads only ``equals``, so a range or
        empty/not-empty entry that left it filled would show that SPA a wrong
        "= <n>" filter. Same rule #1847 applies to date, text and list entries."""
        cases = {
            "between": {"kind": "number", "equals": "3", "op": "between", "min": "1", "max": "5"},
            "between one bound": {"kind": "number", "equals": "3", "op": "between", "min": "1"},
            "empty": {"kind": "number", "equals": "3", "op": "empty"},
            "not_empty": {"kind": "number", "equals": "0", "op": "not_empty"},
            # Whitespace counts as filled, matching the date/text/list guards.
            "whitespace equals": {"kind": "number", "equals": " ", "op": "empty"},
        }
        for i, (label, entry) in enumerate(cases.items()):
            with self.subTest(label):
                r = self._post(entry, name=f"Mismatch{i}")
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertEqual(
                    r.data["detail"], "state_json.customFields number equals must be empty unless op is eq."
                )
        self.assertFalse(SavedFilter.objects.filter(board=self.board).exists())

    def test_eq_and_absent_op_keep_their_equals(self):
        """The legacy operator (explicit or absent) is the one that uses
        ``equals``; a non-eq op with ``equals: ""`` is accepted."""
        for i, entry in enumerate((
            {"kind": "number", "equals": "5"},
            {"kind": "number", "equals": "5", "op": "eq"},
            {"kind": "number", "equals": "", "op": "eq"},
            {"kind": "number", "equals": "", "op": "between", "min": "1", "max": "5"},
            {"kind": "number", "equals": "", "op": "empty"},
        )):
            with self.subTest(entry=entry):
                r = self._post(entry, name=f"Ok{i}")
                self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)

    def test_fixture_non_eq_entries_leave_equals_empty(self):
        """The shared fixture the SPA parity test also reads keeps the rule."""
        for entry in _filter_fixture()["numberFilterValidEntries"]:
            if entry.get("op", "eq") != "eq":
                with self.subTest(entry=entry):
                    self.assertEqual(entry["equals"], "")

    def test_non_eq_op_without_equals_key_is_400_not_500(self):
        """#3044 security-review: the ``equals`` string check runs before the
        operator rule, so an entry that omits the key is a 400, never a KeyError."""
        for i, entry in enumerate((
            {"kind": "number", "op": "between", "min": "1", "max": "5"},
            {"kind": "number", "op": "empty"},
            {"kind": "number"},
        )):
            with self.subTest(i=i):
                r = self._post(entry, name=f"NoEquals{i}")
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIsInstance(r.data["detail"], str)

    def test_stored_mismatched_entry_still_lists(self):
        """The check runs on write only: a row saved before #3051 (1.3 alphas
        accepted it) still lists unchanged, so no reader breaks."""
        entry = {"kind": "number", "equals": "3", "op": "between", "min": "1", "max": "5"}
        saved = SavedFilter.objects.create(
            user=self.user,
            board=self.board,
            name="Stored",
            state_json={**EMPTY_FILTER_STATE, "customFields": {"7": entry}},
        )
        r = self.client.get(self.url)
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        listed = next(f for f in r.data if f["id"] == saved.id)
        self.assertEqual(listed["state_json"]["customFields"]["7"], entry)

    def test_date_entries_unchanged(self):
        """The legacy date entry (no op) and its equals string check are the same
        as before #2357; #1847's date operators are covered below."""
        ok = self._post({"kind": "date", "equals": "2026-11-13"})
        self.assertEqual(ok.status_code, status.HTTP_201_CREATED, ok.data)
        for label, entry in {
            "equals not str": {"kind": "date", "equals": 5},
            "equals missing": {"kind": "date"},
            "equals too long": {"kind": "date", "equals": "x" * 501},
            "equals NUL": {"kind": "date", "equals": "a\u0000b"},
        }.items():
            with self.subTest(label):
                r = self._post(entry)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIsInstance(r.data["detail"], str)


class SavedFilterCustomFieldOperatorStateTests(TestCase):
    """#1847 — date / text / choice / multi-select entries accept op and their
    operand keys additively; #1309 — the top-level cardJoin."""

    def setUp(self):
        self.user = User.objects.create_user(username="otto", password="pass")
        self.board = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = f"/api/v1/boards/{self.board.id}/saved-filters/"

    def _post(self, entry, name="F", **extra):
        return self.client.post(
            self.url,
            {"name": name, "state_json": {**EMPTY_FILTER_STATE, "customFields": {"7": entry}, **extra}},
            format="json",
        )

    def test_enums_match_shared_fixture(self):
        from boards.serializers import SavedFilterSerializer as S

        fx = _filter_fixture()
        self.assertEqual(set(fx["dateFilterOps"]), S._CF_DATE_OPS)
        self.assertEqual(set(fx["dateRelativePresets"]), S._CF_DATE_RELATIVE)
        self.assertEqual(set(fx["textFilterOps"]), S._CF_TEXT_OPS)
        self.assertEqual(set(fx["choiceFilterOps"]), S._CF_CHOICE_OPS)
        self.assertEqual(set(fx["multiFilterOps"]), S._CF_MULTI_OPS)
        self.assertEqual(set(fx["cardJoinValues"]), S._CARD_JOIN_VALUES)

    def test_valid_entries_save_and_round_trip(self):
        """Legacy shapes (no op) included: every pre-#1847 saved filter keeps saving."""
        fx = _filter_fixture()
        entries = fx["dateFilterValidEntries"] + fx["textFilterValidEntries"] + fx["listFilterValidEntries"]
        for i, entry in enumerate(entries):
            with self.subTest(entry=entry):
                r = self._post(entry, name=f"F{i}")
                self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
                listed = self.client.get(self.url)
                saved = next(f for f in listed.data if f["id"] == r.data["id"])
                self.assertEqual(saved["state_json"]["customFields"]["7"], entry)

    def test_non_legacy_entries_leave_the_legacy_key_empty(self):
        """The old-SPA rule: every fixture entry with a non-legacy op carries an
        empty legacy key, so a pre-#1847 client reads it as an inactive filter."""
        legacy = {"date": ("equals", "eq"), "text": ("query", "contains"), "choice": ("values", "in"), "multi_choice": ("values", "any")}
        fx = _filter_fixture()
        for entry in fx["dateFilterValidEntries"] + fx["textFilterValidEntries"] + fx["listFilterValidEntries"]:
            key, default = legacy[entry["kind"]]
            if entry.get("op", default) != default:
                with self.subTest(entry=entry):
                    self.assertFalse(entry[key])

    def test_legacy_op_keeps_its_legacy_key(self):
        """The legacy operator (or none) is the one that uses the legacy key."""
        for i, entry in enumerate((
            {"kind": "date", "equals": "2026-11-03", "op": "eq"},
            {"kind": "text", "query": "bob", "op": "contains"},
            {"kind": "choice", "values": ["High"], "op": "in"},
            {"kind": "multi_choice", "values": ["a"], "op": "any"},
        )):
            with self.subTest(entry=entry):
                r = self._post(entry, name=f"Legacy{i}")
                self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)

    def test_invalid_operator_payloads_rejected_with_string_detail(self):
        long_str = "x" * 501
        d = {"kind": "date", "equals": ""}
        t = {"kind": "text", "query": ""}
        c = {"kind": "choice", "values": []}
        m = {"kind": "multi_choice", "values": []}
        cases = {
            "date unknown op": {**d, "op": "on"},
            "date op list": {**d, "op": []},
            "date op dict": {**d, "op": {}},
            "date between no bounds": {**d, "op": "between", "min": " ", "max": ""},
            "date before no max": {**d, "op": "before", "min": "2026-01-01"},
            "date after no min": {**d, "op": "after", "max": "2026-01-01"},
            "date relative no preset": {**d, "op": "relative"},
            "date relative unknown preset": {**d, "op": "relative", "preset": "next_week"},
            "date relative preset list": {**d, "op": "relative", "preset": ["today"]},
            "date min not str": {**d, "op": "after", "min": 20260101},
            "date max too long": {**d, "op": "before", "max": long_str},
            "date min NUL": {**d, "op": "after", "min": "2026\u0000"},
            "text unknown op": {**t, "op": "regex", "operand": "a"},
            "text op list": {**t, "op": ["exact"]},
            "text exact no operand": {**t, "op": "exact"},
            "text starts blank operand": {**t, "op": "starts", "operand": "  "},
            "text operand not str": {**t, "op": "exact", "operand": 5},
            "text operand too long": {**t, "op": "exact", "operand": long_str},
            "text operand NUL": {**t, "op": "exact", "operand": "a\u0000"},
            "text query missing": {"kind": "text", "op": "empty"},
            "choice unknown op": {**c, "op": "any"},
            "choice op dict": {**c, "op": {}},
            "choice not_in no operands": {**c, "op": "not_in"},
            "choice not_in empty operands": {**c, "op": "not_in", "operands": []},
            "choice operands not list": {**c, "op": "not_in", "operands": "High"},
            "choice operand not str": {**c, "op": "not_in", "operands": [1]},
            "choice operands too many": {**c, "op": "not_in", "operands": ["a"] * 51},
            "choice operand NUL": {**c, "op": "not_in", "operands": ["a\u0000"]},
            "multi unknown op": {**m, "op": "in"},
            "multi all no operands": {**m, "op": "all"},
            "multi none no operands": {**m, "op": "none", "operands": []},
            "multi operand too long": {**m, "op": "all", "operands": [long_str]},
            # An older SPA reads only the legacy key, so a new operator must leave it empty.
            "date before with equals": {"kind": "date", "equals": "2026-11-03", "op": "before", "max": "2026-11-03"},
            "date empty with equals": {"kind": "date", "equals": "2026-11-03", "op": "empty"},
            "text exact with query": {"kind": "text", "query": "bob", "op": "exact", "operand": "bob"},
            "text empty with query": {"kind": "text", "query": "bob", "op": "empty"},
            "choice not_in with values": {"kind": "choice", "values": ["High"], "op": "not_in", "operands": ["High"]},
            "choice empty with values": {"kind": "choice", "values": ["High"], "op": "empty"},
            "multi all with values": {"kind": "multi_choice", "values": ["a"], "op": "all", "operands": ["a"]},
            "multi none with values": {"kind": "multi_choice", "values": ["a"], "op": "none", "operands": ["a"]},
        }
        for i, (label, entry) in enumerate(cases.items()):
            with self.subTest(label):
                r = self._post(entry, name=f"Invalid{i}")
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIsInstance(r.data["detail"], str)

    def test_card_join(self):
        for i, join in enumerate(("and", "or")):
            r = self._post({"kind": "text", "query": ""}, name=f"J{i}", cardJoin=join)
            self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
            self.assertEqual(r.data["state_json"]["cardJoin"], join)
        # Absent stays valid: every pre-#1309 saved filter.
        r = self._post({"kind": "text", "query": ""}, name="Jabsent")
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertNotIn("cardJoin", r.data["state_json"])
        for i, bad in enumerate(("OR", "any", "", None, 1, True, [], {}, ["or"])):
            with self.subTest(bad=bad):
                r = self._post({"kind": "text", "query": ""}, name=f"Jbad{i}", cardJoin=bad)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIsInstance(r.data["detail"], str)

    def test_label_join(self):
        """#3048 — labelJoin takes cardJoin's values; absent stays valid (every older saved filter)."""
        for i, join in enumerate(("and", "or")):
            r = self._post({"kind": "text", "query": ""}, name=f"LJ{i}", labelIds=[1, 2], labelJoin=join)
            self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
            self.assertEqual(r.data["state_json"]["labelJoin"], join)
        r = self._post({"kind": "text", "query": ""}, name="LJabsent", labelIds=[1, 2])
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertNotIn("labelJoin", r.data["state_json"])
        for i, bad in enumerate(("OR", "any", "all", "", None, 1, True, [], {}, ["or"])):
            with self.subTest(bad=bad):
                r = self._post({"kind": "text", "query": ""}, name=f"LJbad{i}", labelJoin=bad)
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIsInstance(r.data["detail"], str)


class SavedFilterDimensionFilterStateTests(TestCase):
    """#2653 — choice entries accept resolutions/unassigned/stale additively."""

    def setUp(self):
        self.user = User.objects.create_user(username="dana", password="pass")
        self.board = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = f"/api/v1/boards/{self.board.id}/saved-filters/"

    def _post(self, entry, name="F"):
        return self.client.post(
            self.url,
            {"name": name, "state_json": {**EMPTY_FILTER_STATE, "customFields": {"7": entry}}},
            format="json",
        )

    def test_resolutions_match_shared_fixture(self):
        from boards.serializers import SavedFilterSerializer as S

        self.assertEqual(set(_filter_fixture()["dimensionFilterResolutions"]), S._CF_DIMENSION_RESOLUTIONS)

    def test_valid_dimension_entries_save_and_round_trip(self):
        """Includes the pre-1.3 {kind, values} entry, which must keep loading."""
        for i, entry in enumerate(_filter_fixture()["dimensionFilterValidEntries"]):
            with self.subTest(entry=entry):
                r = self._post(entry, name=f"F{i}")
                self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
                listed = self.client.get(self.url)
                self.assertEqual(listed.status_code, status.HTTP_200_OK)
                saved = next(f for f in listed.data if f["id"] == r.data["id"])
                self.assertEqual(saved["state_json"]["customFields"]["7"], entry)

    def test_older_saved_filter_still_loads(self):
        """A filter stored before #2653 (written straight to the row, never through
        the new validator) lists unchanged."""
        legacy = {**EMPTY_FILTER_STATE, "customFields": {"7": {"kind": "choice", "values": ["Approved", "Blocked"]}}}
        row = SavedFilter.objects.create(board=self.board, user=self.user, name="Legacy", state_json=legacy)
        listed = self.client.get(self.url)
        self.assertEqual(listed.status_code, status.HTTP_200_OK)
        saved = next(f for f in listed.data if f["id"] == row.id)
        self.assertEqual(saved["state_json"]["customFields"], legacy["customFields"])

    def test_invalid_dimension_payloads_rejected_with_string_detail(self):
        base = {"kind": "choice", "values": []}
        cases = {
            "unknown resolution": {**base, "resolutions": ["satisfied"]},
            "resolutions not list": {**base, "resolutions": "open"},
            "resolutions null": {**base, "resolutions": None},
            "resolution list item": {**base, "resolutions": [["open"]]},
            "resolution dict item": {**base, "resolutions": [{}]},
            "resolution int item": {**base, "resolutions": [1]},
            "duplicate resolutions": {**base, "resolutions": ["open", "open"]},
            "too many resolutions": {**base, "resolutions": ["open", "not_set", "done", "not_applicable", "open"]},
            "unassigned not bool": {**base, "unassigned": "yes"},
            "unassigned int": {**base, "unassigned": 1},
            "unassigned null": {**base, "unassigned": None},
            "stale not bool": {**base, "stale": "true"},
            "stale list": {**base, "stale": []},
            "values missing": {"kind": "choice", "resolutions": ["open"]},
        }
        for i, (label, entry) in enumerate(cases.items()):
            with self.subTest(label):
                # Unique name per case: a wrongly saved case must not mask later
                # ones with a duplicate-name 400.
                r = self._post(entry, name=f"Invalid{i}")
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
                self.assertIsInstance(r.data["detail"], str)

    def test_unknown_and_multi_choice_dimension_keys_are_ignored(self):
        """Pre-1.3 tolerance is kept: extra keys never 400 (saved filters are public since 1.0)."""
        cases = {
            "unknown key": {"kind": "choice", "values": [], "resolution": ["open"]},
            "unknown key on multi_choice": {"kind": "multi_choice", "values": [], "extra": 1},
            "dimension key on multi_choice": {"kind": "multi_choice", "values": [], "resolutions": ["open"]},
            "malformed dimension key on multi_choice": {"kind": "multi_choice", "values": [], "stale": "yes"},
        }
        for i, (label, entry) in enumerate(cases.items()):
            with self.subTest(label):
                r = self._post(entry, name=f"Tolerated{i}")
                self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)


def _lane_rule(rid=1, **kw):
    return {"kind": "rule", "id": rid, "join": "and", "field": 7, "op": "is", "value": "Priya", **kw}


class SavedFilterLaneFilterStateTests(TestCase):
    """#2205 — laneFilter accepted, bounded, and never a 500."""

    def setUp(self):
        self.user = User.objects.create_user(username="lane", password="pass")
        self.board = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = f"/api/v1/boards/{self.board.id}/saved-filters/"

    def _post(self, state, name="Lanes"):
        return self.client.post(self.url, {"name": name, "state_json": state}, format="json")

    def _assert_400(self, lane_filter, name="Lanes"):
        r = self._post({**EMPTY_FILTER_STATE, "laneFilter": lane_filter}, name=name)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertIsInstance(r.data["detail"], str)
        return r

    def test_valid_lane_filter_round_trips(self):
        lane_filter = {
            "items": [
                _lane_rule(1),
                {"kind": "rule", "id": 2, "join": "and", "field": 8, "op": "between", "min": "50000", "max": ""},
                {
                    "kind": "group", "id": 3, "join": "or",
                    "rules": [
                        _lane_rule(4, field=9, value="Jo"),
                        _lane_rule(5, join="or", op="is_not", value="Sam"),
                    ],
                },
                # Incomplete rules (no field yet) are kept; the client ignores them.
                {"kind": "rule", "id": 6, "join": "and", "field": None, "op": "is"},
            ]
        }
        state = {**EMPTY_FILTER_STATE, "laneFilter": lane_filter}
        r = self._post(state)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["state_json"], state)

    def test_checkbox_and_multi_select_rules_round_trip_unchanged(self):
        # #2438 — the server checks the rule's shape, not the field's type, so
        # a checkbox "is true" and a multi-select "is" / "is_not" entry save
        # exactly as sent, with no new keys. A presence operator stays rejected
        # on a custom field.
        lane_filter = {
            "items": [
                _lane_rule(1, field=20, value="true"),
                _lane_rule(2, join="or", field=21, value="web"),
                _lane_rule(3, join="and", field=21, op="is_not", value="APAC"),
            ]
        }
        state = {**EMPTY_FILTER_STATE, "laneFilter": lane_filter}
        r = self._post(state)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["state_json"], state)
        self._assert_400({"items": [_lane_rule(1, field=20, op="is_set")]})
        self._assert_400({"items": [_lane_rule(1, field=21, op="is_empty")]})

    def test_multi_select_several_values_round_trip(self):
        # #2659 — a multi-select rule may name several values in ``values``
        # beside the one-value shape, which still saves unchanged. The server
        # checks the shape, not the field's choices (no board context).
        lane_filter = {
            "items": [
                _lane_rule(1, field=21, value="EMEA"),
                {"kind": "rule", "id": 2, "join": "or", "field": 21, "op": "is", "values": ["EMEA", "APAC"]},
                {"kind": "rule", "id": 3, "join": "and", "field": 21, "op": "is_not", "values": ["web", "ios"]},
                {
                    "kind": "group", "id": 4, "join": "or",
                    "rules": [{"kind": "rule", "id": 5, "join": "and", "field": 21, "op": "is", "values": [f"v{i}" for i in range(100)]}],
                },
            ]
        }
        state = {**EMPTY_FILTER_STATE, "laneFilter": lane_filter}
        r = self._post(state)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["state_json"], state)
        listed = self.client.get(self.url)
        self.assertEqual(listed.status_code, status.HTTP_200_OK)
        self.assertEqual(next(f for f in listed.data if f["id"] == r.data["id"])["state_json"], state)

    def test_multi_select_values_rejected_shapes(self):
        # #2659 — bounded, typed, only on is / is_not over a swimlane field id,
        # and never mixed with value, min or max. Always a 400, never a 500.
        def vrule(**kw):
            base = {"kind": "rule", "id": 1, "join": "and", "field": 21, "op": "is", "values": ["EMEA", "APAC"]}
            return {"items": [{**base, **kw}]}

        cases = {
            "not a list": vrule(values="EMEA"),
            "dict": vrule(values={"a": 1}),
            "empty": vrule(values=[]),
            "too many": vrule(values=[f"v{i}" for i in range(101)]),
            "non-string entry": vrule(values=["EMEA", 5]),
            "unhashable entry": vrule(values=[["EMEA"]]),
            "empty entry": vrule(values=["EMEA", ""]),
            "entry too long": vrule(values=["x" * 501]),
            "long entries over the cap": vrule(values=["x" * 500] * 101),
            "nul entry": vrule(values=["EM\u0000EA"]),
            "with value": vrule(value="EMEA"),
            "with empty value": vrule(value=""),
            "with min": vrule(min="1"),
            "between op": vrule(op="between"),
            "contains op": vrule(op="contains", value="E"),
            "presence op": vrule(op="is_set"),
            "builtin text field": vrule(field="name"),
            "builtin enum field": vrule(field="health_status", values=["on_track", "at_risk"]),
            "no field": vrule(field=None),
        }
        # A unique name per case, and the detail must name the lane filter: a wrongly
        # accepted case would otherwise leave every later one failing on the duplicate
        # name and still pass a status-only check.
        for i, (label, lane_filter) in enumerate(cases.items()):
            with self.subTest(label):
                r = self._assert_400(lane_filter, name=f"Lanes {i}")
                self.assertIn("laneFilter", r.data["detail"])

    def test_hide_unmatched_round_trips(self):
        # #2214 — an optional bool beside items; with no rules it keeps items: [].
        for lane_filter in ({"items": [_lane_rule(1)], "hideUnmatched": True}, {"items": [], "hideUnmatched": True}, {"items": [_lane_rule(1)], "hideUnmatched": False}):
            with self.subTest(lane_filter=lane_filter):
                state = {**EMPTY_FILTER_STATE, "laneFilter": lane_filter}
                r = self._post(state)
                self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
                self.assertEqual(r.data["state_json"], state)
                self.client.delete(f"{self.url}{r.data['id']}/")

    def test_hide_unmatched_must_be_bool(self):
        for bad in ("yes", 1, 0, None, [], {}):
            with self.subTest(bad=bad):
                self._assert_400({"items": [], "hideUnmatched": bad})

    def test_hide_unmatched_without_items_rejected(self):
        self._assert_400({"hideUnmatched": True})

    def test_filter_without_lane_filter_still_saves(self):
        r = self._post(EMPTY_FILTER_STATE)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertNotIn("laneFilter", r.data["state_json"])

    def test_invalid_shapes_rejected_with_string_detail(self):
        long_str = "x" * 501
        cases = {
            "not an object": [],
            "missing items": {},
            "extra top-level key": {"items": [], "x": 1},
            "items not list": {"items": {}},
            "rule not dict": {"items": ["a"]},
            "unknown rule key": {"items": [_lane_rule(extra=1)]},
            "bad op": {"items": [_lane_rule(op="starts_with")]},
            "bad join": {"items": [_lane_rule(join="xor")]},
            "id negative": {"items": [_lane_rule(-1)]},
            "id bool": {"items": [_lane_rule(True)]},
            "id str": {"items": [_lane_rule("1")]},
            "id too big": {"items": [_lane_rule(2**31)]},
            # #2336: only the built-in names are accepted as a string field.
            "field str": {"items": [_lane_rule(field="title")]},
            "field numeric str": {"items": [_lane_rule(field="7")]},
            "field bool": {"items": [_lane_rule(field=False)]},
            "value not str": {"items": [_lane_rule(value=5)]},
            "value too long": {"items": [_lane_rule(value=long_str)]},
            "min not str": {"items": [_lane_rule(op="between", min=1)]},
            "nested group": {
                "items": [{"kind": "group", "id": 1, "join": "and", "rules": [
                    {"kind": "group", "id": 2, "join": "and", "rules": []}]}]
            },
            "group rules not list": {"items": [{"kind": "group", "id": 1, "join": "and", "rules": {}}]},
            "unknown group key": {"items": [{"kind": "group", "id": 1, "join": "and", "rules": [], "x": 1}]},
            "group id missing": {"items": [{"kind": "group", "join": "and", "rules": []}]},
        }
        # A unique name per case, and the detail must name the lane filter: a wrongly
        # accepted case would otherwise leave every later one failing on the duplicate
        # name and still pass a status-only check.
        for i, (label, lane_filter) in enumerate(cases.items()):
            with self.subTest(label):
                r = self._assert_400(lane_filter, name=f"Lanes {i}")
                self.assertIn("laneFilter", r.data["detail"])

    def test_builtin_field_rules_round_trip(self):
        """#2336 — rules on the built-in "name" and "contact_email" fields save
        alone, in groups, and mixed with custom field ids."""
        lane_filter = {
            "items": [
                _lane_rule(1, field="name", value="Acme Corp"),
                {
                    "kind": "group", "id": 2, "join": "or",
                    "rules": [
                        _lane_rule(3, field="contact_email", op="wildcard", value="*@acme.*"),
                        _lane_rule(4, join="or", field=7, value="Priya"),
                        _lane_rule(5, field="name", op="not_contains", value=""),
                    ],
                },
                _lane_rule(6, field="contact_email", op="is_not", value="pat@acme.com"),
            ]
        }
        state = {**EMPTY_FILTER_STATE, "laneFilter": lane_filter}
        r = self._post(state)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["state_json"], state)

    def test_builtin_field_rules_rejected_when_malformed(self):
        """#2336 — unknown or wrongly-cased names, unhashable fields (400, not
        500), and range operators or bounds on a built-in are all 400s."""
        cases = {
            "unknown name": _lane_rule(field="title"),
            "empty string": _lane_rule(field=""),
            "case-sensitive": _lane_rule(field="Name"),
            "list": _lane_rule(field=["name"]),
            "dict": _lane_rule(field={}),
            "between on name": {"kind": "rule", "id": 1, "join": "and", "field": "name", "op": "between", "min": "a"},
            "min on email": _lane_rule(field="contact_email", op="is", min="a"),
            "max on name": _lane_rule(field="name", op="is", max="z"),
        }
        for label, rule in cases.items():
            with self.subTest(label):
                r = self._assert_400({"items": [rule]})
                if label in ("unknown name", "list", "dict"):
                    self.assertIn("built-in field name", r.data["detail"])

    def test_text_op_rules_round_trip(self):
        """#2226/#2227 — `contains`, `not_contains` and `wildcard` are accepted
        on a value string, including the empty string an untouched input saves
        (the client ignores it)."""
        for op in ("contains", "not_contains", "wildcard"):
            with self.subTest(op):
                lane_filter = {
                    "items": [
                        _lane_rule(1, op=op, value="ross"),
                        _lane_rule(2, join="or", op=op, value=""),
                        _lane_rule(3, op=op, value="x" * 500),
                    ]
                }
                state = {**EMPTY_FILTER_STATE, "laneFilter": lane_filter}
                r = self._post(state)
                self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
                self.assertEqual(r.data["state_json"], state)
                # The saved-filter name is unique per user and board.
                SavedFilter.objects.filter(pk=r.data["id"]).delete()

    def test_health_status_rules_round_trip(self):
        """#2247 — the built-in health field: is / is not over the enum, is set / is empty with no operand."""
        health = {"field": "health_status"}
        lane_filter = {
            "items": [
                _lane_rule(1, op="is", value="at_risk", **health),
                _lane_rule(2, join="or", op="is_not", value="on_track", **health),
                # is_set / is_empty carry no operand at all.
                {"kind": "rule", "id": 3, "join": "or", "field": "health_status", "op": "is_set"},
            ]
        }
        lane_filter["items"].append({"kind": "rule", "id": 4, "join": "and", "field": "health_status", "op": "is_empty"})
        state = {**EMPTY_FILTER_STATE, "laneFilter": lane_filter}
        r = self._post(state)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["state_json"], state)

    def test_health_status_half_built_rules_accepted(self):
        """The popover creates an is-rule with no value yet, and clearing the
        dropdown leaves "" — Save filter must not 400 on either."""
        health = {"field": "health_status"}
        for op in ("is", "is_not"):
            for label, rule in {
                "no value": {k: v for k, v in _lane_rule(op=op, **health).items() if k != "value"},
                "empty value": _lane_rule(op=op, value="", **health),
            }.items():
                with self.subTest(f"{op}: {label}"):
                    r = self.client.post(
                        self.url,
                        {"name": f"{op}-{label}", "state_json": {**EMPTY_FILTER_STATE, "laneFilter": {"items": [rule]}}},
                        format="json",
                    )
                    self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)

    def test_health_status_rules_reject_unknown_values_and_shapes(self):
        health = {"field": "health_status"}
        cases = {
            "unknown value": _lane_rule(op="is", value="purple", **health),
            "unknown value is_not": _lane_rule(op="is_not", value="ON_TRACK", **health),
            "value not str": _lane_rule(op="is", value=["at_risk"], **health),
            "text op": _lane_rule(op="contains", value="risk", **health),
            "between": _lane_rule(op="between", **health),
            "with min": _lane_rule(op="is", value="at_risk", min="1", **health),
            "is_set with value": _lane_rule(op="is_set", value="at_risk", **health),
            "is_empty with value": _lane_rule(op="is_empty", value="", **health),
            "is_set on name": _lane_rule(op="is_set", field="name"),
            "is_empty on custom field": {k: v for k, v in _lane_rule(op="is_empty").items() if k != "value"},
        }
        for label, rule in cases.items():
            with self.subTest(label):
                self._assert_400({"items": [rule]})

    def test_text_op_rules_rejected_outside_their_bounds(self):
        for op in ("contains", "not_contains", "wildcard"):
            cases = {
                "value too long": _lane_rule(op=op, value="x" * 501),
                "no value": {k: v for k, v in _lane_rule(op=op).items() if k != "value"},
                "value not str": _lane_rule(op=op, value=["ross"]),
                "with min": _lane_rule(op=op, min="1"),
                "with max": _lane_rule(op=op, max="9"),
                "value with NUL": _lane_rule(op=op, value="ro\x00ss"),
            }
            for label, rule in cases.items():
                with self.subTest(f"{op}: {label}"):
                    self._assert_400({"items": [rule]})

    def test_unknown_op_still_rejected(self):
        self._assert_400({"items": [_lane_rule(op="starts_with", value="e")]})

    def test_oversized_lane_filter_rejected(self):
        with self.subTest("too many items"):
            self._assert_400({"items": [_lane_rule(i) for i in range(21)]})
        with self.subTest("too many rules across groups"):
            groups = [
                {"kind": "group", "id": 100 + g, "join": "and", "rules": [_lane_rule(g * 20 + i) for i in range(20)]}
                for g in range(3)
            ]
            self._assert_400({"items": groups})

    def test_unhashable_lane_values_are_400_not_500(self):
        for label, rule in {
            "op list": _lane_rule(op=[]),
            "op dict": _lane_rule(op={}),
            "join list": _lane_rule(join=[]),
            "kind list": _lane_rule(kind=[]),
        }.items():
            with self.subTest(label):
                self._assert_400({"items": [rule]})
        with self.subTest("group join dict"):
            self._assert_400({"items": [{"kind": "group", "id": 1, "join": {}, "rules": []}]})

    def test_lane_nul_characters_are_400_not_500(self):
        nul = "a\u0000b"
        for key in ("value", "min", "max"):
            with self.subTest(key):
                r = self._assert_400({"items": [_lane_rule(**{key: nul})]})
                self.assertIn("NUL", r.data["detail"])


    def test_lane_id_rules_round_trip(self):
        """#3133 — the Lane built-in names one swimlane by id: is / is not over a digit string."""
        lane_filter = {
            "items": [
                _lane_rule(1, field="lane", op="is", value="42"),
                _lane_rule(2, join="or", field="lane", op="is_not", value="7"),
                # A half-built rule (no value picked yet) saves, like every other dropdown rule.
                _lane_rule(3, field="lane", op="is", value=""),
            ]
        }
        state = {**EMPTY_FILTER_STATE, "laneFilter": lane_filter}
        r = self._post(state)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data["state_json"], state)

    def test_lane_id_rules_reject_other_shapes(self):
        lane = {"field": "lane"}
        cases = {
            "name not id": _lane_rule(op="is", value="Backend", **lane),
            "negative": _lane_rule(op="is", value="-1", **lane),
            "past max id": _lane_rule(op="is", value=str(2**31), **lane),
            "huge digit string": _lane_rule(op="is", value="9" * 5000, **lane),
            "non-ascii digits": _lane_rule(op="is", value="\u0664\u0662", **lane),
            "int not str": _lane_rule(op="is", value=42, **lane),
            "text op": _lane_rule(op="contains", value="4", **lane),
            "between": {k: v for k, v in _lane_rule(op="between", min="1", **lane).items() if k != "value"},
            "is_set": {k: v for k, v in _lane_rule(op="is_set", **lane).items() if k != "value"},
            "several values": {k: v for k, v in _lane_rule(op="is", values=["1", "2"], **lane).items() if k != "value"},
        }
        for label, rule in cases.items():
            with self.subTest(label):
                self._assert_400({"items": [rule]})


class SavedFilterStageFilterStateTests(TestCase):
    """#2367 — subColumnIds / trackStates accepted, bounded and type-checked."""

    def setUp(self):
        self.user = User.objects.create_user(username="alice", password="pass")
        self.board = _make_board(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.url = f"/api/v1/boards/{self.board.id}/saved-filters/"

    def _post(self, state):
        return self.client.post(self.url, {"name": "Stages", "state_json": state}, format="json")

    def test_valid_stage_filters_round_trip(self):
        state = {**EMPTY_FILTER_STATE, "subColumnIds": [3, 4], "trackStates": ["open", "not_applicable"]}
        r = self._post(state)
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertEqual(r.data["state_json"]["subColumnIds"], [3, 4])
        self.assertEqual(r.data["state_json"]["trackStates"], ["open", "not_applicable"])

    def test_filter_saved_without_stage_keys_still_loads(self):
        self.assertEqual(self._post(EMPTY_FILTER_STATE).status_code, status.HTTP_201_CREATED)

    def test_invalid_stage_filters_rejected(self):
        cases = {
            "ids not list": {"subColumnIds": "3"},
            "ids bool": {"subColumnIds": [True]},
            "ids string": {"subColumnIds": ["3"]},
            "ids too many": {"subColumnIds": list(range(51))},
            "state unknown": {"trackStates": ["satisfied"]},
            "state not list": {"trackStates": "open"},
            "state not str": {"trackStates": [1]},
            "state too many": {"trackStates": ["open", "done", "not_applicable", "open"]},
        }
        for label, extra in cases.items():
            with self.subTest(label):
                r = self._post({**EMPTY_FILTER_STATE, **extra})
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_parent_filter_round_trips_and_is_type_checked(self):
        """#2209 — parentFilter is optional: "any", "none" or a positive card id."""
        for value in ("any", "none", 42):
            with self.subTest(value):
                # A distinct name per save: names are unique per board.
                r = self.client.post(
                    self.url, {"name": f"Parent {value}", "state_json": {**EMPTY_FILTER_STATE, "parentFilter": value}},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_201_CREATED)
                self.assertEqual(r.data["state_json"]["parentFilter"], value)
        for value in (True, 0, -1, "42", "some", None, [1], 2**31):
            with self.subTest(value):
                r = self._post({**EMPTY_FILTER_STATE, "parentFilter": value})
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_parent_lane_filter_round_trips_and_is_type_checked(self):
        """#2370 — parentLaneFilter is optional: a positive lane id; absent is Any."""
        r = self.client.post(
            self.url, {"name": "Parent lane", "state_json": {**EMPTY_FILTER_STATE, "parentLaneFilter": 7}}, format="json",
        )
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        self.assertEqual(r.data["state_json"]["parentLaneFilter"], 7)
        for value in (True, 0, -1, "7", "any", None, [1], 2**31):
            with self.subTest(value):
                r = self._post({**EMPTY_FILTER_STATE, "parentLaneFilter": value})
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_planned_filter_round_trips_and_is_type_checked(self):
        """#2550 — plannedFilter is optional: "hide" or "only"; absent is Any."""
        import json
        from pathlib import Path

        from boards.serializers import SavedFilterSerializer as S

        for value in ("hide", "only"):
            with self.subTest(value):
                r = self.client.post(
                    self.url, {"name": f"Planned {value}", "state_json": {**EMPTY_FILTER_STATE, "plannedFilter": value}},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_201_CREATED)
                self.assertEqual(r.data["state_json"]["plannedFilter"], value)
        for value in ("any", "", "Hide", True, None, 1, ["hide"]):
            with self.subTest(value):
                r = self._post({**EMPTY_FILTER_STATE, "plannedFilter": value})
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        fixture = json.loads((Path(__file__).parent / "fixtures" / "filter_state_keys.json").read_text())
        self.assertEqual(sorted(S._PLANNED_FILTER_VALUES), sorted(fixture["plannedFilterValues"]))

    def test_entry_filter_round_trips_and_is_type_checked(self):
        """#2656 — entryFilter is optional: "unmet" or "overridden"; absent is Any."""
        import json
        from pathlib import Path

        from boards.serializers import SavedFilterSerializer as S

        for value in ("unmet", "overridden"):
            with self.subTest(value):
                r = self.client.post(
                    self.url, {"name": f"Entry {value}", "state_json": {**EMPTY_FILTER_STATE, "entryFilter": value}},
                    format="json",
                )
                self.assertEqual(r.status_code, status.HTTP_201_CREATED)
                self.assertEqual(r.data["state_json"]["entryFilter"], value)
        for value in ("any", "", "Unmet", True, None, 1, ["unmet"]):
            with self.subTest(value):
                r = self._post({**EMPTY_FILTER_STATE, "entryFilter": value})
                self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        fixture = json.loads((Path(__file__).parent / "fixtures" / "filter_state_keys.json").read_text())
        self.assertEqual(sorted(S._ENTRY_FILTER_VALUES), sorted(fixture["entryFilterValues"]))

    def test_parent_filter_bound_matches_shared_fixture(self):
        import json
        from pathlib import Path

        from boards.serializers import SavedFilterSerializer as S

        fixture = json.loads((Path(__file__).parent / "fixtures" / "filter_state_keys.json").read_text())
        self.assertEqual(S._PARENT_FILTER_MAX_ID, fixture["parentFilterMaxId"])

    def test_track_state_enum_and_bound_match_shared_fixture(self):
        import json
        from pathlib import Path

        from boards.serializers import SavedFilterSerializer as S

        fixture = json.loads((Path(__file__).parent / "fixtures" / "filter_state_keys.json").read_text())
        self.assertEqual(sorted(S._TRACK_STATES), sorted(fixture["trackStates"]))
        self.assertEqual(S._STAGE_FILTER_MAX_ITEMS, fixture["stageFilterMaxIds"])
